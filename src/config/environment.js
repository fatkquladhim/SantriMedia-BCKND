import dotenv from 'dotenv';
dotenv.config();

const requiredEnvVars = [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
];

for (const envVar of requiredEnvVars) {
    if (!process.env[envVar]) {
        throw new Error(`Missing required environment variable: ${envVar}`);
    }
}

const DEFAULT_FRONTEND_URL = 'http://localhost:3000';

/**
 * FRONTEND_URL boleh berisi beberapa origin yang dipisah koma. Setiap origin
 * dinormalisasi tanpa trailing slash supaya bisa dipakai apa adanya untuk CORS
 * maupun link email — kalau tidak, origin kedua dan seterusnya akan ikut
 * tersisip ke dalam URL callback.
 */
const frontendOrigins = (process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL)
    .split(',')
    .map(origin => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

export const env = {
    port: parseInt(process.env.PORT || '5000', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
    frontendUrl: process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL,
    frontendOrigins,
    // Link di email hanya butuh satu origin, yaitu yang pertama terdaftar.
    authCallbackUrl: `${frontendOrigins[0] ?? DEFAULT_FRONTEND_URL}/auth/callback`,

    supabase: {
        url: process.env.SUPABASE_URL,
        anonKey: process.env.SUPABASE_ANON_KEY,
        serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    },

    openRouter: {
        apiKey: process.env.OPENROUTER_API_KEY || '',
        model: process.env.OPENROUTER_MODEL || 'google/gemini-2.0-flash-001',
        appUrl: process.env.OPENROUTER_APP_URL || 'http://localhost:3000',
        appName: process.env.OPENROUTER_APP_NAME || 'ERP Pesantren Multimedia',
    },

    googleDrive: {
        clientId: process.env.GOOGLE_CLIENT_ID || '',
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
        redirectUri: process.env.GOOGLE_REDIRECT_URI || '',
        tokenSecret: process.env.GOOGLE_TOKEN_SECRET || '',
    },
};
