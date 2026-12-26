<?php

declare(strict_types=1);

namespace Vaulter\Slides\Support;

use Illuminate\Contracts\Database\Query\Expression as ExpressionContract;
use Illuminate\Database\Connection;
use stdClass;

final class SlidesClock
{
    /** @return literal-string */
    public static function nowLiteral(Connection $db): string
    {
        return $db->getDriverName() === 'pgsql'
            ? 'clock_timestamp()'
            : "strftime('%Y-%m-%d %H:%M:%f', 'now')";
    }

    public static function nowExpr(Connection $db): ExpressionContract
    {
        return $db->raw(self::nowLiteral($db));
    }

    public static function offsetTimestamp(Connection $db, int $seconds): string
    {
        if ($db->getDriverName() === 'pgsql') {
            $row = $db->selectOne('SELECT (clock_timestamp() + make_interval(secs => ?))::text AS ts', [$seconds]);
        } else {
            $modifier = ($seconds >= 0 ? '+' : '').$seconds.' seconds';
            $row = $db->selectOne("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', ?) AS ts", [$modifier]);
        }

        return $row instanceof stdClass && is_string($row->ts ?? null)
            ? $row->ts
            : gmdate('Y-m-d H:i:s', time() + $seconds);
    }
}
