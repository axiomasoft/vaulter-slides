<?php

declare(strict_types=1);

namespace Vaulter\Slides\Data;

use Illuminate\Http\Request;
use Packman\Attributes\Api;
use stdClass;
use Vaulter\Slides\Support\CanonicalJson;

#[Api(since: '1.0')]
final readonly class SlidesCommandInput
{
    /**
     * @param array<string, mixed> $operation
     */
    public function __construct(
        public string $commandId,
        public string $ifMatch,
        public ?int $expectedGeneration,
        public array $operation,
        public string $fingerprint,
    ) {}

    public static function fromRequest(Request $request, stdClass $body): self
    {
        $ifMatchHeader = $request->header('If-Match');
        if (!is_string($ifMatchHeader) || trim($ifMatchHeader) === '') {
            $ifMatchHeader = $request->header('X-Vaulter-If-Match');
        }
        if (!is_string($ifMatchHeader) || trim($ifMatchHeader) === '') {
            throw new SlidesProblem(
                SlidesErrorCode::PreconditionRequired,
                'Missing If-Match or X-Vaulter-If-Match precondition header.',
            );
        }

        $commandIdRaw = $body->command_id ?? $body->operationId ?? $request->header('Idempotency-Key');
        if (!is_string($commandIdRaw) || trim($commandIdRaw) === '' || strlen($commandIdRaw) > 255) {
            throw new SlidesProblem(
                SlidesErrorCode::InvalidCommand,
                'command_id (or Idempotency-Key header) must be a non-empty string up to 255 bytes.',
            );
        }

        $expectedGeneration = null;
        if (property_exists($body, 'expected_generation') && $body->expected_generation !== null) {
            if (!is_int($body->expected_generation) || $body->expected_generation < 0) {
                throw new SlidesProblem(
                    SlidesErrorCode::InvalidCommand,
                    'expected_generation must be a non-negative integer.',
                );
            }
            $expectedGeneration = $body->expected_generation;
        }

        $operationObj = $body->operation ?? null;
        if (!$operationObj instanceof stdClass || !is_string($operationObj->type ?? null) || trim($operationObj->type) === '') {
            throw new SlidesProblem(
                SlidesErrorCode::InvalidCommand,
                'operation must be a JSON object with a non-empty type.',
            );
        }

        $operationEncoded = CanonicalJson::encode($operationObj);
        /** @var array<string, mixed> $operationArray */
        $operationArray = json_decode($operationEncoded, true, 128, JSON_THROW_ON_ERROR);

        $fingerprintPayload = (object) [
            'expected_generation' => $expectedGeneration,
            'operation' => $operationObj,
        ];

        return new self(
            commandId: $commandIdRaw,
            ifMatch: trim($ifMatchHeader),
            expectedGeneration: $expectedGeneration,
            operation: $operationArray,
            fingerprint: CanonicalJson::sha256($fingerprintPayload),
        );
    }
}
