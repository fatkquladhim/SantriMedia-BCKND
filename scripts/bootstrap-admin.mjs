// Bootstrap admin pertama.
//
// Menjalankan skrip ini HANYA perlu sekali, untuk membuat akun admin
// pertama. Setelah itu semua user lain dibuat lewat /dashboard/admin/users
// atau daftar sendiri lalu disetujui dari /dashboard/admin/registrations.
//
// Cara pakai:
//   node scripts/bootstrap-admin.mjs anda@email.com "PasswordRahasia123"
//
// SUPABASE_SERVICE_ROLE_KEY dibaca dari backend/.env.
// Password bisa juga diberi lewat env ADMIN_PASSWORD.
// Akun yang dibuat langsung berstatus active, TIDAK pending, jadi tidak
// perlu approval dan langsung bisa masuk ke dashboard.

import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
config({ path: resolve(here, '..', '.env') })

const email = process.argv[2]
const password = process.argv[3] || process.env.ADMIN_PASSWORD

if (!email) {
    console.error('Cara pakai: node scripts/bootstrap-admin.mjs anda@email.com "Password123"')
    process.exit(1)
}
if (!password || password.length < 8) {
    console.error('Password minimal 8 karakter. Berikan sebagai argumen ke-2 atau lewat env ADMIN_PASSWORD.')
    process.exit(1)
}

const SUPABASE_URL = process.env.SUPABASE_URL
const SR = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SUPABASE_URL || !SR) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY belum terisi di backend/.env')
    process.exit(1)
}

const admin = createClient(SUPABASE_URL, SR, {
    auth: { autoRefreshToken: false, persistSession: false },
})

;(async () => {
    // 1. Jangan buat ulang kalau email sudah dipakai.
    const { data: existing } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
    const sudah = (existing?.users || []).find(u => u.email?.toLowerCase() === email.toLowerCase())

    let userId
    if (sudah) {
        userId = sudah.id
        console.log(`User sudah ada (${userId}), akan dippedromosikan jadi admin.`)
    } else {
        const { data, error } = await admin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: { full_name: 'Administrator' },
        })
        if (error) { console.error('Gagal membuat user:', error.message); process.exit(1) }
        userId = data.user.id
        console.log(`User dibuat: ${userId}`)
    }

    // 2. Naikkan jadi admin + aktif. Melewati trigger handle_new_user
    //    yang membuat profil pending.
    const { error: pErr } = await admin
        .from('profiles')
        .update({
            base_role: 'admin',
            status: 'active',
            email_verified: true,
            is_profile_complete: true,
            full_name: 'Administrator',
        })
        .eq('id', userId)

    if (pErr) { console.error('Gagal menaikkan privilege:', pErr.message); process.exit(1) }

    // 3. Verifikasi
    const { data: p } = await admin
        .from('profiles')
        .select('email, base_role, status, is_profile_complete')
        .eq('id', userId)
        .single()

    console.log('\nSelesai. Status admin pertama:')
    console.table(p)
    console.log(`\nLogin: ${email}`)
    console.log('Catatan: NIS kosong adalah normal untuk admin; NIS hanya untuk anggota yang disetujui.')
})()
