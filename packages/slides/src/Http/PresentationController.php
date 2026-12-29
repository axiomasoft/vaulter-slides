<?php

declare(strict_types=1);

namespace Vaulter\Slides\Http;

use Illuminate\Http\Request;
use stdClass;
use Symfony\Component\HttpFoundation\Response;
use Vaulter\Drive\Http\Support\NodeRequestContext;
use Vaulter\Drive\Operations\DriveContext;
use Vaulter\Drive\Vaulter;
use Vaulter\Slides\Contracts\SlidesOperations;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;

final readonly class PresentationController
{
    public function __construct(
        private NodeRequestContext $contexts,
        private Vaulter $vaulter,
        private SlidesOperations $slides,
        private SlidesProblemResponder $responder,
    ) {}

    public function create(Request $request, string $drive): Response
    {
        return $this->responder->handle($request, function () use ($request, $drive): Response {
            $targetContext = $this->resolveDriveContext($request, $drive);
            $body = $this->responder->decodeJsonBody($request);

            $name = $body->name ?? null;
            if (!is_string($name) || trim($name) === '') {
                throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'name is required and must be a non-empty string.');
            }

            $parentId = $this->optionalScalarId(property_exists($body, 'parent_id') ? $body->parent_id : null, 'parent_id');
            $templateNodeId = $this->optionalScalarId(
                property_exists($body, 'template_node_id') ? $body->template_node_id : null,
                'template_node_id',
            );

            $initialDeck = null;
            if (property_exists($body, 'deck') && $body->deck !== null) {
                if (!$body->deck instanceof stdClass) {
                    throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'deck must be a JSON object.');
                }
                /** @var array<string, mixed> $decodedDeck */
                $decodedDeck = json_decode(json_encode($body->deck, JSON_THROW_ON_ERROR), true, 128, JSON_THROW_ON_ERROR);
                $initialDeck = $decodedDeck;
            } elseif (property_exists($body, 'slides') && $body->slides !== null) {
                if (!is_array($body->slides)) {
                    throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'slides must be a JSON array.');
                }
                /** @var list<mixed> $decodedSlides */
                $decodedSlides = json_decode(json_encode($body->slides, JSON_THROW_ON_ERROR), true, 128, JSON_THROW_ON_ERROR);
                $initialDeck = [
                    'title' => $name,
                    'slides' => $decodedSlides,
                ];
            }

            $templateContext = $templateNodeId !== null ? $this->contexts->resolve($request, $templateNodeId) : null;

            $created = $this->slides->create(
                context: $targetContext,
                name: $name,
                parentId: $parentId,
                initialDeck: $initialDeck,
                templateNodeId: $templateNodeId,
                templateContext: $templateContext,
            );

            $response = response()->json(['data' => $created], 201);
            $etag = $created['etag'] ?? null;
            if (is_string($etag) && $etag !== '') {
                $response->setEtag($etag);
            }

            return $response;
        });
    }

    public function show(Request $request, string $node): Response
    {
        return $this->responder->handle($request, function () use ($request, $node): Response {
            $role = $this->resolveRole($request);
            $context = $this->contexts->resolve($request, $node);
            $data = $this->slides->show($context, $node, $role);

            $response = response()->json(['data' => $data], 200);
            $etag = $data['etag'] ?? null;
            if (is_string($etag) && $etag !== '') {
                $response->setEtag($etag);
            }

            return $response;
        });
    }

    public function outline(Request $request, string $node): Response
    {
        return $this->responder->handle($request, function () use ($request, $node): Response {
            $role = $this->resolveRole($request);
            $context = $this->contexts->resolve($request, $node);
            $data = $this->slides->outline($context, $node, $role);

            $response = response()->json(['data' => $data], 200);
            $etag = $data['etag'] ?? null;
            if (is_string($etag) && $etag !== '') {
                $response->setEtag($etag);
            }

            return $response;
        });
    }

    private function resolveRole(Request $request): string
    {
        $role = $request->query('role', 'presenter');
        if (!is_string($role) || ($role !== 'presenter' && $role !== 'audience')) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, 'Query parameter role must be "presenter" or "audience".');
        }

        return $role;
    }

    private function resolveDriveContext(Request $request, string $drive): DriveContext
    {
        $handle = $this->vaulter->findDriveById($drive);
        if ($handle === null) {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Target drive is unavailable.');
        }
        $rootId = $handle->model()->root_node_id;
        if ((!is_string($rootId) && !is_int($rootId)) || (string) $rootId === '') {
            throw new SlidesProblem(SlidesErrorCode::ResourceUnavailable, 'Target drive root is unavailable.');
        }

        return $this->contexts->resolve($request, (string) $rootId);
    }

    private function optionalScalarId(mixed $value, string $field): ?string
    {
        if ($value === null) {
            return null;
        }
        if (!is_string($value) && !is_int($value)) {
            throw new SlidesProblem(SlidesErrorCode::InvalidRequest, sprintf('%s must be a string or integer identifier.', $field));
        }
        $str = trim((string) $value);

        return $str === '' ? null : $str;
    }
}
