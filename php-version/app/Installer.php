<?php
declare(strict_types=1);

namespace RB;

final class Installer
{
    private const REGIONS = [
        ['code' => 'HO', 'name' => 'Head Office', 'type' => 'head_office', 'cost_center' => '0111.01', 'address' => 'Jl. Soekarno Hatta, Bandung'],
        ['code' => 'JABAR', 'name' => 'Regional Jawa Barat', 'type' => 'regional', 'cost_center' => '0112.01', 'address' => 'Bandung, Jawa Barat'],
        ['code' => 'JATENG', 'name' => 'Regional Jawa Tengah', 'type' => 'regional', 'cost_center' => '0112.02', 'address' => 'Semarang, Jawa Tengah'],
        ['code' => 'JATIM', 'name' => 'Regional Jawa Timur', 'type' => 'regional', 'cost_center' => '0112.04', 'address' => 'Surabaya, Jawa Timur'],
        ['code' => 'BALINUSRA', 'name' => 'Regional Bali Nusra', 'type' => 'regional', 'cost_center' => '0112.04', 'address' => 'Denpasar, Bali'],
        ['code' => 'SUMBAGSEL', 'name' => 'Regional Sumbagsel', 'type' => 'regional', 'cost_center' => '0112.03', 'address' => 'Palembang, Sumatera Selatan'],
        ['code' => 'KALIMANTAN', 'name' => 'Regional Kalimantan', 'type' => 'regional', 'cost_center' => '0112.05', 'address' => 'Balikpapan, Kalimantan Timur'],
    ];

    private const USERS = [
        ['admin', 'Administrator', 'admin', 'HO', 'Administrator Sistem', 'admin123'],
        ['finance', 'Okeu Nur Andini P', 'finance', 'HO', 'Project Finance', 'finance123'],
        ['approver', 'Cecep Kanda', 'approver', 'HO', 'Direktur', 'approver123'],
        ['gmdev', 'Arief Nugroho', 'gm_dev', 'HO', 'GM Development', 'gmdev123'],
        ['gmops', 'Irawan Setiadi', 'gm_ops', 'HO', 'GM Operasional', 'gmops123'],
        ['keu.ho', 'Seri Wahyuni', 'admin_reg', 'HO', 'Admin Keuangan Head Office', 'keu123'],
        ['jabar', 'Acep Hilman Murdiansyah', 'regional', 'JABAR', 'PM Regional Jawa Barat', 'jabar123'],
        ['jateng', 'Andy Wilyam', 'regional', 'JATENG', 'PM Regional Jawa Tengah', 'jateng123'],
        ['jatim', 'Cecep Arip S (Asep)', 'regional', 'JATIM', 'PM Regional Jawa Timur', 'jatim123'],
        ['balinusra', 'Aditya Khaerul Akmal', 'regional', 'BALINUSRA', 'PM Regional Bali Nusra', 'balinusra123'],
        ['sumbagsel', 'Doddi ridwansyah', 'regional', 'SUMBAGSEL', 'PM Regional Sumbagsel', 'sumbagsel123'],
        ['kalimantan', 'Yono suryono', 'regional', 'KALIMANTAN', 'PM Regional Kalimantan', 'kalimantan123'],
        ['headoffice', 'Riska Fauziah', 'regional', 'HO', 'PM Regional Head Office', 'headoffice123'],
        ['keu.jabar', 'Admin Keuangan Jawa Barat', 'admin_reg', 'JABAR', 'Admin Keuangan Regional', 'jabar123'],
        ['keu.jateng', 'Admin Keuangan Jawa Tengah', 'admin_reg', 'JATENG', 'Admin Keuangan Regional', 'jateng123'],
        ['keu.jatim', 'Admin Keuangan Jawa Timur', 'admin_reg', 'JATIM', 'Admin Keuangan Regional', 'jatim123'],
        ['keu.balinusra', 'Admin Keuangan Bali Nusra', 'admin_reg', 'BALINUSRA', 'Admin Keuangan Regional', 'balinusra123'],
        ['keu.sumbagsel', 'Admin Keuangan Sumbagsel', 'admin_reg', 'SUMBAGSEL', 'Admin Keuangan Regional', 'sumbagsel123'],
        ['keu.kalimantan', 'Admin Keuangan Kalimantan', 'admin_reg', 'KALIMANTAN', 'Admin Keuangan Regional', 'kalimantan123'],
    ];

    public static function ensure(): void
    {
        $sql = file_get_contents(RB_ROOT . '/schema/mysql.sql');
        if ($sql === false) {
            throw new \RuntimeException('Schema database tidak ditemukan');
        }
        foreach (explode(';', $sql) as $statement) {
            if (trim($statement) !== '') {
                Database::pdo()->exec($statement);
            }
        }
        if (Audit::setting('schema_version') === '1') {
            return;
        }
        if (Util::int(Database::value('SELECT COUNT(*) FROM users')) === 0) {
            self::seed();
        }
        Audit::setSetting('schema_version', '1');
        Audit::setSetting('nota_drive_folder', 'https://drive.google.com/drive/folders/1hGGbr_DGD_wPZkYASiahVtnd7ihdk9d7');
        if (Util::int(Database::value('SELECT COUNT(*) FROM projects')) === 0) {
            try {
                ProjectService::sync((string) $GLOBALS['rb_config']['source_workbook']);
            } catch (\Throwable $e) {
                error_log('[RB] Sinkronisasi project awal dilewati: ' . $e->getMessage());
            }
        }
    }

    private static function seed(): void
    {
        $seedFile = RB_ROOT . '/data/seed-data.json';
        $seed = is_file($seedFile) ? json_decode((string) file_get_contents($seedFile), true) : [];
        $ts = Util::nowIso();
        Database::transaction(static function () use ($seed, $ts): void {
            $regionIds = [];
            foreach (self::REGIONS as $region) {
                $existing = Database::value('SELECT id FROM regionals WHERE code = ? LIMIT 1', [$region['code']]);
                $regionIds[$region['code']] = $existing
                    ? Util::int($existing)
                    : Database::insert('regionals', [...$region, 'active' => 1, 'created_at' => $ts]);
            }

            if (Util::int(Database::value('SELECT COUNT(*) FROM accounts')) === 0) {
                foreach ($seed['accounts'] ?? [] as $account) {
                    Database::insert('accounts', [
                        'code' => (string) $account['code'], 'name' => (string) $account['name'],
                        'header' => $account['header'] ?? null, 'nature' => $account['nature'] ?? null,
                    ]);
                }
            }
            if (Util::int(Database::value('SELECT COUNT(*) FROM employees')) === 0) {
                foreach ($seed['employees'] ?? [] as $employee) {
                    Database::insert('employees', [
                        'code' => $employee['code'] ?? null, 'name' => (string) $employee['name'],
                        'category' => $employee['category'] ?? null, 'position' => null, 'phone' => null,
                    ]);
                }
            }

            $userIds = [];
            foreach (self::USERS as [$username, $name, $role, $region, $title, $password]) {
                $employeeCode = Database::value("SELECT code FROM employees WHERE name = ? AND code LIKE '01.%' ORDER BY id LIMIT 1", [$name]);
                $effectivePassword = $role === 'admin' ? (string) $GLOBALS['rb_config']['admin_password'] : $password;
                $userIds[$username] = Database::insert('users', [
                    'username' => $username, 'name' => $name, 'email' => $username . '@raihbintang.co.id',
                    'role' => $role, 'regional_id' => $regionIds[$region], 'title' => $title, 'active' => 1,
                    'password_hash' => Auth::hash($effectivePassword), 'created_at' => $ts,
                    'menu_access' => null, 'employee_code' => $employeeCode ?: null,
                ]);
            }

            if (Util::int(Database::value('SELECT COUNT(*) FROM approval_steps')) === 0) {
                foreach (self::REGIONS as $region) {
                    $adminReg = self::findUser($region['code'], 'admin_reg');
                    $regional = self::findUser($region['code'], 'regional');
                    $steps = [
                        [1, 'Dibuat oleh Admin Keuangan Reg', 'admin_reg', $adminReg],
                        [2, 'Diperiksa oleh PM Regional masing-masing', 'regional', $regional],
                        [3, 'Diketahui oleh GM Development', 'gm_dev', ['gmdev', 'Arief Nugroho']],
                        [4, 'Disetujui oleh GM Operasional', 'gm_ops', ['gmops', 'Irawan Setiadi']],
                    ];
                    foreach ($steps as [$level, $title, $role, $person]) {
                        $userId = $person ? $userIds[$person[0]] : null;
                        $name = $person ? $person[1] : null;
                        $employeeCode = $userId ? Database::value('SELECT employee_code FROM users WHERE id = ?', [$userId]) : null;
                        Database::insert('approval_steps', [
                            'regional_id' => $regionIds[$region['code']], 'level' => $level, 'title' => $title,
                            'role' => $role, 'user_id' => $userId, 'active' => 1,
                            'employee_code' => $employeeCode ?: null, 'approver_name' => $name,
                        ]);
                    }
                }
            }

            Audit::setSetting('company_name', $seed['company'] ?? 'PT. RAIH BINTANG');
            Audit::setSetting('tagline', $seed['tagline'] ?? 'CONTINUES IMPROVEMENT');
            Audit::setSetting('address', 'Bandung - Indonesia');
            Audit::setSetting('app_name', 'Aplikasi Pengajuan Anggaran & Jurnal');
        });
    }

    private static function findUser(string $region, string $role): ?array
    {
        foreach (self::USERS as $user) {
            if ($user[2] === $role && $user[3] === $region) {
                return [$user[0], $user[1]];
            }
        }
        return null;
    }
}
