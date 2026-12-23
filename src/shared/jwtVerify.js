import { createRemoteJWKSet, jwtVerify } from 'jose';
import { env } from '../config/environment.js';
import { supabaseAdmin } from '../config/supabase.js';
import { logger } from './logger.js';

// Definitive token rejection errors — never trigger an HTTP fallback to Supabase Auth.
const NON_FALLBACK_JWT_CODES = new Set([
    'ERR_JWT_EXPIRED',
    'ERR_JWS_INVALID',
    'ERR_JWT_INVALID',
    'ERR_JWT_CLAIM_VALIDATION_FAILED',
    'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
]);

// JWKS — fetched once, cached for 5 minutes
let jwksCache = { jwks: null, fetchedAt: 0 };
const JWKS_TTL_MS = 5 * 60 * 1000;
const AUTH_ISSUER = `${env.supabase.url.replace(/\/+$/, '')}/auth/v1`;

async function getJWKS() {
    const now = Date.now();
    if (jwksCache.jwks && now - jwksCache.fetchedAt < JWKS_TTL_MS) {
        return jwksCache.jwks;
    }
    const jwksUrl = new URL(`${AUTH_ISSUER}/.well-known/jwks.json`);
    jwksCache = { jwks: createRemoteJWKSet(jwksUrl), fetchedAt: now };
    return jwksCache.jwks;
}

export function shouldFallbackToAuthApi(err) {
    return !NON_FALLBACK_JWT_CODES.has(err?.code);
}

/**
 * Verify JWT locally using Supabase JWKS endpoint + jose library.
 * Falls back to Supabase Auth HTTP API only on JWKS/network/unknown-key errors.
 */
export async function verifyJWT(token) {
    try {
        const jwks = await getJWKS();
        const { payload } = await jwtVerify(token, jwks, {
            issuer: AUTH_ISSUER,
            audience: 'authenticated',
        });
        return payload;
    } catch (localErr) {
        if (!shouldFallbackToAuthApi(localErr)) {
            throw localErr;
        }
        logger.warn({ err: localErr.message, code: localErr.code }, 'Local JWT verification failed, attempting HTTP fallback');
        const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
        if (error || !user) {
            throw new Error(error?.message || 'User not found', { cause: localErr });
        }
        return {
            sub: user.id,
            email: user.email,
            ...user,
        };
    }
}