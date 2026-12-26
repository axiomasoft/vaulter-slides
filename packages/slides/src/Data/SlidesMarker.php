<?php

declare(strict_types=1);

namespace Vaulter\Slides\Data;

use Packman\Attributes\Api;
use Vaulter\Slides\Support\StrongEtag;

#[Api(since: '1.0')]
final readonly class SlidesMarker
{
    public function __construct(
        public int $generation,
        public int $position,
        public string $sha256,
    ) {}

    public function etag(string $nodeId): string
    {
        return StrongEtag::format($nodeId, $this->generation, $this->position);
    }

    /** @return array{generation: int, position: int, sha256: string} */
    public function toArray(): array
    {
        return [
            'generation' => $this->generation,
            'position' => $this->position,
            'sha256' => $this->sha256,
        ];
    }
}
