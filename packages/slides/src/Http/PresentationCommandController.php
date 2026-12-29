<?php

declare(strict_types=1);

namespace Vaulter\Slides\Http;

use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Vaulter\Drive\Http\Support\NodeRequestContext;
use Vaulter\Slides\Contracts\SlidesOperations;
use Vaulter\Slides\Data\SlidesCommandInput;

final readonly class PresentationCommandController
{
    public function __construct(
        private NodeRequestContext $contexts,
        private SlidesOperations $slides,
        private SlidesProblemResponder $responder,
    ) {}

    public function commit(Request $request, string $node): Response
    {
        return $this->responder->handle($request, function () use ($request, $node): Response {
            $context = $this->contexts->resolve($request, $node);
            $body = $this->responder->decodeJsonBody($request);
            $command = SlidesCommandInput::fromRequest($request, $body);

            $outcome = $this->slides->commit($context, $node, $command);
            $status = ($outcome['state'] ?? null) === 'running' ? 202 : 200;

            $response = response()->json(['data' => $outcome], $status);
            $etag = $outcome['etag'] ?? null;
            if (is_string($etag) && $etag !== '') {
                $response->setEtag($etag);
            }

            return $response;
        });
    }

    public function status(Request $request, string $node, string $command): Response
    {
        return $this->responder->handle($request, function () use ($request, $node, $command): Response {
            $context = $this->contexts->resolve($request, $node);
            $outcome = $this->slides->commandStatus($context, $node, $command);

            $response = response()->json(['data' => $outcome], 200);
            $etag = $outcome['etag'] ?? null;
            if (is_string($etag) && $etag !== '') {
                $response->setEtag($etag);
            }

            return $response;
        });
    }
}
