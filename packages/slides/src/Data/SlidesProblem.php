<?php

declare(strict_types=1);

namespace Vaulter\Slides\Data;

use Packman\Attributes\Api;
use RuntimeException;

#[Api(since: '1.0')]
final class SlidesProblem extends RuntimeException
{
    /**
     * @param array<string, scalar|null> $meta
     */
    public function __construct(
        public readonly SlidesErrorCode $errorCode,
        public readonly string $detail,
        public readonly array $meta = [],
        ?int $status = null,
    ) {
        parent::__construct($detail, $status ?? $errorCode->status());
    }

    public function status(): int
    {
        return $this->getCode() > 0 ? $this->getCode() : $this->errorCode->status();
    }
}
