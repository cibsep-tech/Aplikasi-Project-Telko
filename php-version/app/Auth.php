<?php
declare(strict_types=1);

namespace RB;

final class Auth
{
    private const COOKIE = 'rb_session';

    public static function token(): ?string
    {
        $token = $_COOKIE[self::COOKIE] ?? '';
        return preg_match('/^[a-f0-9]{64}$/', (string) $token) ? (string) $token : null;
    }

    public static function user(): ?array
    {
        $token = self::token();
        if (!$token) {
            return null;
        }
        $row = Database::one(
            'SELECT u.*, r.name AS regional_name, r.code AS regional_code, r.type AS regional_type
             FROM sessions s JOIN users u ON u.id = s.user_id
             LEFT JOIN regionals r ON r.id = u.regional_id
             WHERE s.token = ? AND s.expires_at > ? AND u.active = 1 LIMIT 1',
            [$token, self::now()]
        );
        return $row ? Util::castRow($row) : null;
    }

    public static function login(string $username, string $password, ?int $regionId): array
    {
        $username = mb_strtolower(trim($username));
        $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? 'local');
        $state = Database::one('SELECT attempts, locked_until FROM login_attempts WHERE ip = ? AND username = ? LIMIT 1', [$ip, $username]);
        if ($state && Util::int($state['attempts']) >= 8 && strtotime((string) $state['locked_until']) > time()) {
            throw new HttpError('Terlalu banyak percobaan login. Coba lagi 10 menit lagi.', 429);
        }

        $user = Database::one(
            'SELECT u.*, r.name AS regional_name, r.code AS regional_code, r.type AS regional_type
             FROM users u LEFT JOIN regionals r ON r.id = u.regional_id
             WHERE LOWER(u.username) = ? LIMIT 1',
            [$username]
        );
        if (!$user || !Util::bool($user['active']) || !password_verify($password, (string) $user['password_hash'])) {
            $attempts = Util::int($state['attempts'] ?? 0) + 1;
            $locked = $attempts >= 8 ? gmdate('Y-m-d\TH:i:s.v\Z', time() + 600) : null;
            Database::query(
                'INSERT INTO login_attempts (ip, username, attempts, locked_until) VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE attempts = VALUES(attempts), locked_until = VALUES(locked_until)',
                [$ip, $username, $attempts, $locked]
            );
            throw new HttpError('Username atau password salah', 401);
        }
        if ($regionId && Util::int($user['regional_id']) !== $regionId) {
            throw new HttpError('Akun ini tidak terdaftar pada regional yang dipilih', 403);
        }
        if (Access::isRegional($user) && !$user['regional_id']) {
            throw new HttpError('Akun regional belum terhubung ke regional. Hubungi administrator.', 403);
        }
        Database::delete('login_attempts', 'ip = ? AND username = ?', [$ip, $username]);
        Database::delete('sessions', 'expires_at <= ?', [self::now()]);

        $token = bin2hex(random_bytes(32));
        $expires = gmdate('Y-m-d\TH:i:s.v\Z', time() + Util::int($GLOBALS['rb_config']['session_days'], 7) * 86400);
        Database::insert('sessions', ['token' => $token, 'user_id' => $user['id'], 'created_at' => self::now(), 'expires_at' => $expires]);
        Audit::log($user, 'login', 'session', $user['id'], 'Login dari ' . $ip);
        $clean = Access::cleanUser(Util::castRow($user));
        return Response::json(['user' => $clean], 200, ['Set-Cookie' => self::cookie($token, $expires)]);
    }

    public static function logout(): Response
    {
        $token = self::token();
        if ($token) {
            Database::delete('sessions', 'token = ?', [$token]);
        }
        return Response::json(['ok' => true], 200, ['Set-Cookie' => self::cookie('', self::now(), true)]);
    }

    public static function changePassword(array $user, string $current, string $new): array
    {
        if (mb_strlen($new) < 6) {
            throw new HttpError('Password baru minimal 6 karakter');
        }
        $hash = (string) Database::value('SELECT password_hash FROM users WHERE id = ?', [$user['id']], '');
        if (!password_verify($current, $hash)) {
            throw new HttpError('Password lama tidak sesuai');
        }
        Database::update('users', ['password_hash' => password_hash($new, PASSWORD_DEFAULT)], 'id = ?', [$user['id']]);
        Audit::log($user, 'update', 'password', $user['id'], 'Ubah password sendiri');
        return ['ok' => true];
    }

    public static function hash(string $password): string
    {
        return password_hash($password, PASSWORD_DEFAULT);
    }

    public static function cleanUser(?array $user): ?array
    {
        return $user ? Access::cleanUser($user) : null;
    }

    private static function cookie(string $token, string $expires, bool $expire = false): string
    {
        $secure = Util::bool($GLOBALS['rb_config']['cookie_secure'] ?? false)
            || (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
            || strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
        $maxAge = $expire ? 0 : Util::int($GLOBALS['rb_config']['session_days'], 7) * 86400;
        return self::COOKIE . '=' . $token . '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' . $maxAge
            . ($secure ? '; Secure' : '') . ($expire ? '; Expires=Thu, 01 Jan 1970 00:00:00 GMT' : '');
    }

    private static function now(): string
    {
        return Util::nowIso();
    }
}
