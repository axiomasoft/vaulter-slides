<?php

declare(strict_types=1);

namespace Vaulter\Slides\Content;

use Packman\Attributes\Api;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Slides\Support\CanonicalJson;

#[Api(since: '1.0')]
final readonly class DeckContent implements DocumentContent
{
    private string $hash;

    private int $bytes;

    /**
     * @param array<string, mixed> $deck
     */
    public function __construct(private array $deck)
    {
        $canonical = CanonicalJson::encode($this->deck);
        $this->hash = hash('sha256', $canonical);
        $this->bytes = strlen(json_encode(
            $this->deck,
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR,
        ));
    }

    /**
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return $this->deck;
    }

    public function contentHash(): string
    {
        return $this->hash;
    }

    public function sizeInBytes(): int
    {
        return $this->bytes;
    }
}
