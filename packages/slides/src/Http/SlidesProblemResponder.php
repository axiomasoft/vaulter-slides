<?php

declare(strict_types=1);

namespace Vaulter\Slides\Http;

use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use stdClass;
use Symfony\Component\HttpFoundation\Response;
use Vaulter\Drive\Exceptions\Access\PermissionDeniedException;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;
use Vaulter\Drive\Exceptions\Nodes\StorageNotFoundException;
use Vaulter\Drive\Exceptions\Profiles\ProfileRestrictionException;
use Vaulter\Slides\Configuration\SlidesLimits;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;
use Vaulter\Slides\Support\StrictJson;

final readonly class SlidesProblemResponder
{
    public const string API_VERSION = '1';

    /**
     * @param Closure(): Response $call
     */
    public function handle(Request $request, Closure $call): Response
    {
        try {
            $response = $call();
            $response->headers->set('Cache-Control', 'private, no-store');
            $response->headers->set('X-Vaulter-Api-Version', self::API_VERSION);

            return $response;
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException|StorageNotFoundException) {
            return $this->problem($request, new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Presentation resource is unavailable.'));
        } catch (SlidesProblem $problem) {
            return $this->problem($request, $problem);
        }
    }

    public function decodeJsonBody(Request $request): stdClass
    {
        $bytes = $request->getContent();
        $maxBytes = SlidesLimits::fromConfig()->maxBodyBytes;
        if (strlen($bytes) > $maxBytes) {
            throw new SlidesProblem(
                SlidesErrorCode::PayloadTooLarge,
                sprintf('Request body exceeds maximum allowed size of %d bytes.', $maxBytes),
                ['max_body_bytes' => $maxBytes],
            );
        }
        if (trim($bytes) === '') {
            return new stdClass;
        }

        return StrictJson::decodeObject($bytes);
    }

    public function problem(Request $request, SlidesProblem $problem): JsonResponse
    {
        $requestId = $this->resolveRequestId($request);
        $meta = $this->redactMeta($problem->meta);

        $payload = [
            'type' => 'https://vaulter.axiomasoft.dev/problems/slides/'.$problem->errorCode->value,
            'title' => $problem->errorCode->title(),
            'status' => $problem->status(),
            'code' => $problem->errorCode->value,
            'detail' => $problem->detail,
            'retryable' => $problem->errorCode->retryable(),
            'request_id' => $requestId,
            'meta' => $meta === [] ? new stdClass : $meta,
        ];

        return response()->json(
            $payload,
            $problem->status(),
            [
                'Content-Type' => 'application/problem+json',
                'Cache-Control' => 'private, no-store',
                'X-Vaulter-Api-Version' => self::API_VERSION,
                'X-Request-Id' => $requestId,
            ],
        );
    }

    private function resolveRequestId(Request $request): string
    {
        $header = $request->header('X-Request-Id') ?? $request->header('X-Correlation-Id');
        if (is_string($header) && trim($header) !== '' && strlen($header) <= 128 && preg_match('/^[\x21-\x7E]+$/', $header) === 1) {
            return $header;
        }

        return Str::uuid7()->toString();
    }

    /**
     * @param  array<string, scalar|null> $meta
     * @return array<string, scalar|null>
     */
    private function redactMeta(array $meta): array
    {
        $redacted = [];
        foreach ($meta as $key => $value) {
            if (preg_match('/(?:secret|token|password|cookie|authorization|notes|rawxml)/i', $key) === 1) {
                continue;
            }
            $redacted[$key] = $value;
        }

        return $redacted;
    }
}
