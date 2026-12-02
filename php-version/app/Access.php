<?php
declare(strict_types=1);

namespace RB;

final class Access
{
    public const REGIONAL_ROLES = ['regional', 'admin_reg'];
    public const WRITER_ROLES = ['admin', 'finance', 'regional', 'admin_reg'];
    public const ROLE_LABELS = [
        'admin' => 'Administrator',
        'admin_reg' => 'Admin Keuangan Regional',
        'regional' => 'PM Regional',
        'finance' => 'Finance Head Office',
        'approver' => 'Approver Head Office',
        'gm_dev' => 'GM Development',
        'gm_ops' => 'GM Operasional',
    ];
    public const MENU_LABELS = [
        'dashboard' => 'Dashboard',
        'pengajuan' => 'Daftar Pengajuan',
        'pengajuan-baru' => 'Buat Pengajuan',
        'persetujuan' => 'Persetujuan',
        'jurnal' => 'Jurnal Pemakaian',
        'buku-besar-akun' => 'Buku Besar Akun',
        'buku-besar-penerima' => 'Buku Besar Penerima',
        'buku-besar-project' => 'Buku Besar Project',
        'rincian-pemakaian' => 'Rincian Pemakaian',
        'rekap' => 'Rekap Jurnal',
        'master-regional' => 'Master Regional',
        'master-pengguna' => 'Pengguna & Akses',
        'master-approval' => 'Alur Approval',
        'akun' => 'Akun & COA',
        'karyawan' => 'Daftar Karyawan',
        'import-jurnal' => 'Import Jurnal Excel',
        'kosongkan-jurnal' => 'Kosongkan Jurnal',
        'kosongkan-pengajuan' => 'Kosongkan Pengajuan',
        'pengaturan' => 'Pengaturan',
    ];
    public const ADMIN_ONLY = [
        'master-regional', 'master-pengguna', 'master-approval', 'import-jurnal',
        'kosongkan-jurnal', 'kosongkan-pengajuan', 'pengaturan',
    ];
    public const MENU_DEFAULTS = [
        'admin' => array_keys(self::MENU_LABELS),
        'admin_reg' => ['dashboard', 'pengajuan', 'pengajuan-baru', 'persetujuan', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
        'regional' => ['dashboard', 'pengajuan', 'persetujuan', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
        'finance' => ['dashboard', 'pengajuan', 'persetujuan', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'rekap', 'akun', 'karyawan'],
        'approver' => ['dashboard', 'pengajuan', 'persetujuan', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
        'gm_dev' => ['dashboard', 'pengajuan', 'persetujuan', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
        'gm_ops' => ['dashboard', 'pengajuan', 'persetujuan', 'jurnal', 'buku-besar-akun', 'buku-besar-penerima', 'buku-besar-project', 'rincian-pemakaian', 'akun', 'karyawan'],
    ];

    public static function isRegional(array $user): bool
    {
        return in_array($user['role'] ?? '', self::REGIONAL_ROLES, true);
    }

    public static function canWriteJournal(array $user): bool
    {
        return in_array($user['role'] ?? '', self::WRITER_ROLES, true);
    }

    public static function effectiveMenuKeys(array $user): array
    {
        if (($user['role'] ?? '') === 'admin') {
            return array_keys(self::MENU_LABELS);
        }
        $raw = $user['menu_access'] ?? null;
        $custom = null;
        if (is_string($raw) && $raw !== '') {
            $decoded = json_decode($raw, true);
            if (is_array($decoded)) {
                $custom = array_map('strval', $decoded);
            }
        }
        if ($custom === null) {
            return self::MENU_DEFAULTS[$user['role']] ?? ['dashboard'];
        }
        $keys = array_values(array_unique(array_filter($custom, static fn(string $key): bool => isset(self::MENU_LABELS[$key]) && !in_array($key, self::ADMIN_ONLY, true))));
        if (!in_array('dashboard', $keys, true)) {
            array_unshift($keys, 'dashboard');
        }
        return $keys;
    }

    public static function hasMenu(array $user, string $key): bool
    {
        return ($user['role'] ?? '') === 'admin' || in_array($key, self::effectiveMenuKeys($user), true);
    }

    public static function requireMenu(array $user, string ...$keys): void
    {
        if (($user['role'] ?? '') === 'admin') {
            return;
        }
        foreach ($keys as $key) {
            if (self::hasMenu($user, $key)) {
                return;
            }
        }
        throw new HttpError('Menu ini tidak tersedia untuk akun Anda', 403);
    }

    public static function sanitizeMenuAccess(mixed $input, string $role): ?string
    {
        if ($input === null) {
            return null;
        }
        if (!is_array($input)) {
            return null;
        }
        $keys = ['dashboard'];
        foreach ($input as $key) {
            $key = (string) $key;
            if (isset(self::MENU_LABELS[$key]) && ($role === 'admin' || !in_array($key, self::ADMIN_ONLY, true))) {
                $keys[] = $key;
            }
        }
        return json_encode(array_values(array_unique($keys)), JSON_UNESCAPED_UNICODE);
    }

    public static function cleanUser(array $row): array
    {
        return [
            'id' => Util::int($row['id']),
            'username' => $row['username'],
            'name' => $row['name'],
            'email' => $row['email'] ?? null,
            'role' => $row['role'],
            'regional_id' => isset($row['regional_id']) ? Util::int($row['regional_id']) : null,
            'regional_name' => $row['regional_name'] ?? null,
            'regional_code' => $row['regional_code'] ?? null,
            'regional_type' => $row['regional_type'] ?? null,
            'title' => $row['title'] ?? null,
            'active' => Util::bool($row['active']),
            'employee_code' => ($row['employee_code'] ?? null) ?: null,
            'menu_keys' => self::effectiveMenuKeys($row),
        ];
    }

    public static function scopedRegionalId(array $user, array $query): ?int
    {
        if (self::isRegional($user)) {
            return Util::int($user['regional_id']);
        }
        return !empty($query['regional_id']) ? Util::int($query['regional_id']) : null;
    }

    public static function canCreateForRegion(array $user, int $regionalId): bool
    {
        if (($user['role'] ?? '') === 'admin') {
            return true;
        }
        if (!self::hasMenu($user, 'pengajuan-baru')) {
            return false;
        }
        return !self::isRegional($user) || Util::int($user['regional_id']) === $regionalId;
    }

    public static function requireRole(array $user, array $roles): void
    {
        if (!in_array($user['role'] ?? '', $roles, true)) {
            throw new HttpError('Anda tidak memiliki hak akses untuk tindakan ini', 403);
        }
    }
}
