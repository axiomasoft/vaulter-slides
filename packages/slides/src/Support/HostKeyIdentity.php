<?php

declare(strict_types=1);

namespace Vaulter\Slides\Support;

use Vaulter\Configuration\IdsOptions;
use Vaulter\Support\Identity;

final class HostKeyIdentity
{
    public const string NIL_UUID = '00000000-0000-0000-0000-000000000000';

    public const string NIL_ULID = '00000000000000000000000000';

    public static function column(mixed $value): int|string
    {
        $normalized = Identity::stringify($value);
        if ($normalized !== '') {
            if (self::mode() === 'bigint' && ctype_digit($normalized)) {
                return (int) $normalized;
            }

            return $normalized;
        }

        return match (self::mode()) {
            'uuid' => self::NIL_UUID,
            'ulid' => self::NIL_ULID,
            'bigint' => 0,
            default => '0',
        };
    }

    private static function mode(): string
    {
        if (function_exists('app') && app()->bound(IdsOptions::class)) {
            return app(IdsOptions::class)->hostKeys;
        }

        $configured = function_exists('config') ? config('vaulter.ids.host_keys', 'string') : 'string';

        return is_string($configured) ? $configured : 'string';
    }
}
