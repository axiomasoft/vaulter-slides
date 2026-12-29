<?php

declare(strict_types=1);

namespace Vaulter\Slides\Http;

use Illuminate\Http\Request;
use stdClass;
use Symfony\Component\HttpFoundation\Response;
use Vaulter\Drive\Http\Support\NodeRequestContext;
use Vaulter\Slides\Contracts\SlidesExchangeOperations;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;

final readonly class PresentationExportController
{
    public function __construct(
        private NodeRequestContext $contexts,
        private SlidesExchangeOperations $exchange,
        private SlidesProblemResponder $responder,
    ) {}

    public function store(Request $request, string $node): Response
    {
        return $this->responder->handle($request, function () use ($request, $node): Response {
            $context = $this->contexts->resolve($request, $node);
            $body = $this->responder->decodeJsonBody($request);

            $kind = $body->kind ?? null;
            if (!is_string($kind) || trim($kind) === '') {
                throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'kind is required (export_pptx or export_static_copy).');
            }

            $requestKey = $body->request_key ?? $request->header('Idempotency-Key');
            if (!is_string($requestKey) || trim($requestKey) === '') {
                throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'request_key or Idempotency-Key header is required.');
            }

            $options = [];
            if (property_exists($body, 'options') && $body->options !== null) {
                if (!$body->options instanceof stdClass) {
                    throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'options must be a JSON object.');
                }
                /** @var array<string, mixed> $decodedOptions */
                $decodedOptions = json_decode(json_encode($body->options, JSON_THROW_ON_ERROR), true, 64, JSON_THROW_ON_ERROR);
                $options = $decodedOptions;
            }
            if (property_exists($body, 'role') && is_string($body->role)) {
                $options['role'] = $body->role;
            }

            $outcome = $this->exchange->createExport($context, $node, $kind, $requestKey, $options);
            $status = $outcome['created'] ? 201 : 200;

            return response()->json(['data' => $outcome['job']], $status);
        });
    }

    public function show(Request $request, string $node, string $job): Response
    {
        return $this->responder->handle($request, function () use ($request, $node, $job): Response {
            $context = $this->contexts->resolve($request, $node);

            return response()->json([
                'data' => $this->exchange->status($context, $node, $job),
            ], 200);
        });
    }

    public function download(Request $request, string $node, string $job): Response
    {
        return $this->responder->handle($request, function () use ($request, $node, $job): Response {
            $context = $this->contexts->resolve($request, $node);
            $result = $this->exchange->download($context, $node, $job);
            $stream = $result['stream'];

            $headers = [
                'Content-Type' => $result['mime'],
                'Cache-Control' => 'private, no-store',
                'X-Content-Type-Options' => 'nosniff',
            ];
            if ($result['sha256'] !== '') {
                $headers['ETag'] = '"'.$result['sha256'].'"';
            }

            return response()->streamDownload(static function () use ($stream): void {
                try {
                    fpassthru($stream);
                } finally {
                    fclose($stream);
                }
            }, $result['filename'], $headers);
        });
    }
}
