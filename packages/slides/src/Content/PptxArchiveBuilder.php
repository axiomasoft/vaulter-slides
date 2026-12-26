<?php

declare(strict_types=1);

namespace Vaulter\Slides\Content;

use Packman\Attributes\Api;
use Vaulter\Slides\Data\SlidesErrorCode;
use Vaulter\Slides\Data\SlidesProblem;
use ZipArchive;

/**
 * Generates valid OOXML `.pptx` archives and detached static copy JSON artifacts from a Deck.
 * Writes safely to a mode-0600 temporary file without extracting untrusted archives to disk.
 */
#[Api(since: '1.0')]
final readonly class PptxArchiveBuilder
{
    private const int EMU_PER_PX = 9525;

    public function __construct(private DeckProjector $projector) {}

    /**
     * Builds a detached JSON static copy artifact projected strictly for `$role`.
     *
     * @param  array<string, mixed>                                                                     $deck
     * @return array{bytes: string, mime: string, extension: string, diagnostics: array<string, mixed>}
     */
    public function buildStaticCopy(array $deck, string $role): array
    {
        $projection = $this->projector->projectForRole($deck, $role);
        $preserved = $this->collectPreservedUnsupportedParts($deck, $role);

        $artifact = [
            'copyKind' => 'static-deck-copy',
            'sourceDeckId' => $deck['deckId'] ?? '',
            'exportedFromRevision' => $deck['revision'] ?? '',
            'role' => $role,
            'projection' => $projection,
            'preservedUnsupportedParts' => $preserved,
        ];

        $bytes = json_encode($artifact, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);

        return [
            'bytes' => $bytes,
            'mime' => 'application/json',
            'extension' => 'json',
            'diagnostics' => [
                'role' => $role,
                'slide_count' => is_array($projection['slides'] ?? null) ? count($projection['slides']) : 0,
                'preserved_unsupported_count' => count($preserved),
            ],
        ];
    }

    /**
     * Builds a valid OOXML `.pptx` archive preserving slides, text runs, speaker notes, dimensions,
     * and verbatim unsupported OOXML parts.
     *
     * @param  array<string, mixed>                                                                     $deck
     * @return array{bytes: string, mime: string, extension: string, diagnostics: array<string, mixed>}
     */
    public function buildPptx(array $deck, string $role = 'presenter'): array
    {
        $projected = $this->projector->projectForRole($deck, $role);
        /** @var list<array<string, mixed>> $slides */
        $slides = is_array($projected['slides'] ?? null) ? array_values($projected['slides']) : [];

        $tmpPath = tempnam(sys_get_temp_dir(), 'vaulter-slides-');
        if (!is_string($tmpPath)) {
            throw new SlidesProblem(SlidesErrorCode::ExportFailed, 'Unable to allocate temporary export file.');
        }
        @chmod($tmpPath, 0600);

        $zip = new ZipArchive;
        if ($zip->open($tmpPath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
            @unlink($tmpPath);
            throw new SlidesProblem(SlidesErrorCode::ExportFailed, 'Unable to open PPTX export archive.');
        }

        try {
            $slideCount = count($slides);
            $widthEmu = (int) round(((float) (is_numeric($deck['slideWidth'] ?? null) ? $deck['slideWidth'] : 1280)) * self::EMU_PER_PX);
            $heightEmu = (int) round(((float) (is_numeric($deck['slideHeight'] ?? null) ? $deck['slideHeight'] : 720)) * self::EMU_PER_PX);

            $notesIndices = [];
            foreach ($slides as $i => $slide) {
                $num = $i + 1;
                $zip->addFromString("ppt/slides/slide{$num}.xml", $this->buildSlideXml($slide));

                $notes = is_string($slide['notes'] ?? null) ? $slide['notes'] : '';
                if ($role === 'presenter' && $notes !== '') {
                    $notesIndices[] = $num;
                    $zip->addFromString("ppt/notesSlides/notesSlide{$num}.xml", $this->buildNotesXml($notes));
                    $zip->addFromString("ppt/slides/_rels/slide{$num}.xml.rels", $this->buildSlideRelsXml($num));
                }
            }

            $preservedParts = [];
            if ($role === 'presenter') {
                foreach ($this->collectPreservedUnsupportedParts($deck, 'presenter') as $part) {
                    $partRef = is_string($part['partRef'] ?? null) ? ltrim($part['partRef'], '/') : '';
                    $raw = is_string($part['rawXmlOrPayload'] ?? null) ? $part['rawXmlOrPayload'] : '';
                    if ($partRef !== '' && !str_contains($partRef, '..') && !str_contains($partRef, '\\') && !isset($preservedParts[$partRef])) {
                        $zip->addFromString($partRef, $raw);
                        $preservedParts[$partRef] = is_string($part['contentType'] ?? null) ? $part['contentType'] : 'application/xml';
                    }
                }
            }

            $zip->addFromString('[Content_Types].xml', $this->buildContentTypesXml($slideCount, $notesIndices, $preservedParts));
            $zip->addFromString('_rels/.rels', $this->buildRootRelsXml());
            $zip->addFromString('ppt/presentation.xml', $this->buildPresentationXml($slideCount, $widthEmu, $heightEmu));
            $zip->addFromString('ppt/_rels/presentation.xml.rels', $this->buildPresentationRelsXml($slideCount));
            $zip->close();

            $bytes = file_get_contents($tmpPath);
            if (!is_string($bytes)) {
                throw new SlidesProblem(SlidesErrorCode::ExportFailed, 'Failed reading serialized PPTX archive.');
            }

            return [
                'bytes' => $bytes,
                'mime' => 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                'extension' => 'pptx',
                'diagnostics' => [
                    'role' => $role,
                    'slide_count' => $slideCount,
                    'notes_slides' => count($notesIndices),
                    'preserved_unsupported_count' => count($preservedParts),
                ],
            ];
        } finally {
            @unlink($tmpPath);
        }
    }

    /**
     * @param  array<string, mixed>       $deck
     * @return list<array<string, mixed>>
     */
    private function collectPreservedUnsupportedParts(array $deck, string $role): array
    {
        $parts = [];
        if ($role === 'presenter' && is_array($deck['unsupportedParts'] ?? null)) {
            foreach ($deck['unsupportedParts'] as $part) {
                if (is_array($part)) {
                    /** @var array<string, mixed> $typed */
                    $typed = $part;
                    $parts[] = $typed;
                }
            }
        }

        $slides = is_array($deck['slides'] ?? null) ? $deck['slides'] : [];
        foreach ($slides as $slide) {
            if (!is_array($slide)) {
                continue;
            }
            if ($role === 'audience' && ($slide['hidden'] ?? false) === true) {
                continue;
            }
            if ($role === 'presenter' && is_array($slide['unsupportedParts'] ?? null)) {
                foreach ($slide['unsupportedParts'] as $part) {
                    if (is_array($part)) {
                        /** @var array<string, mixed> $typed */
                        $typed = $part;
                        $parts[] = $typed;
                    }
                }
            }
            if (is_array($slide['shapes'] ?? null)) {
                $this->collectUnsupportedShapeParts($slide['shapes'], $parts);
            }
        }

        return $parts;
    }

    /**
     * @param array<array-key, mixed>    $shapes
     * @param list<array<string, mixed>> $parts
     */
    private function collectUnsupportedShapeParts(array $shapes, array &$parts): void
    {
        foreach ($shapes as $shape) {
            if (!is_array($shape)) {
                continue;
            }
            if (($shape['kind'] ?? null) === 'unsupported' && is_array($shape['part'] ?? null)) {
                /** @var array<string, mixed> $typedPart */
                $typedPart = $shape['part'];
                $parts[] = $typedPart;
            } elseif (($shape['kind'] ?? null) === 'group' && is_array($shape['children'] ?? null)) {
                $this->collectUnsupportedShapeParts($shape['children'], $parts);
            }
        }
    }

    /**
     * @param list<int>             $notesIndices
     * @param array<string, string> $preservedParts
     */
    private function buildContentTypesXml(int $slideCount, array $notesIndices, array $preservedParts): string
    {
        $overrides = [
            '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
        ];
        for ($i = 1; $i <= $slideCount; $i++) {
            $overrides[] = sprintf(
                '<Override PartName="/ppt/slides/slide%d.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>',
                $i,
            );
        }
        foreach ($notesIndices as $num) {
            $overrides[] = sprintf(
                '<Override PartName="/ppt/notesSlides/notesSlide%d.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>',
                $num,
            );
        }
        foreach ($preservedParts as $partRef => $contentType) {
            $overrides[] = sprintf(
                '<Override PartName="/%s" ContentType="%s"/>',
                $this->xmlEscape($partRef),
                $this->xmlEscape($contentType),
            );
        }

        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            .'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            .'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            .'<Default Extension="xml" ContentType="application/xml"/>'
            .implode('', $overrides)
            .'</Types>';
    }

    private function buildRootRelsXml(): string
    {
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            .'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            .'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
            .'</Relationships>';
    }

    private function buildPresentationXml(int $slideCount, int $widthEmu, int $heightEmu): string
    {
        $sldIds = [];
        for ($i = 1; $i <= $slideCount; $i++) {
            $sldIds[] = sprintf('<p:sldId id="%d" r:id="rId%d"/>', 255 + $i, $i);
        }

        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            .'<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            .'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            .'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
            .'<p:sldIdLst>'.implode('', $sldIds).'</p:sldIdLst>'
            .sprintf('<p:sldSz cx="%d" cy="%d"/>', $widthEmu, $heightEmu)
            .'<p:notesSz cx="6858000" cy="9144000"/>'
            .'</p:presentation>';
    }

    private function buildPresentationRelsXml(int $slideCount): string
    {
        $rels = [];
        for ($i = 1; $i <= $slideCount; $i++) {
            $rels[] = sprintf(
                '<Relationship Id="rId%d" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide%d.xml"/>',
                $i,
                $i,
            );
        }

        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            .'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            .implode('', $rels)
            .'</Relationships>';
    }

    private function buildSlideRelsXml(int $slideNum): string
    {
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            .'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            .sprintf(
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide%d.xml"/>',
                $slideNum,
            )
            .'</Relationships>';
    }

    /**
     * @param array<string, mixed> $slide
     */
    private function buildSlideXml(array $slide): string
    {
        $showAttr = ($slide['hidden'] ?? false) === true ? ' show="0"' : '';
        $shapesXml = [];
        $idCounter = 2;
        $shapes = is_array($slide['shapes'] ?? null) ? $slide['shapes'] : [];
        foreach ($shapes as $shape) {
            if (is_array($shape)) {
                /** @var array<string, mixed> $typed */
                $typed = $shape;
                $shapesXml[] = $this->buildShapeXml($typed, $idCounter);
            }
        }

        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            .'<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            .'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            .'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'.$showAttr.'>'
            .'<p:cSld><p:spTree>'
            .'<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            .'<p:grpSpPr/>'
            .implode('', $shapesXml)
            .'</p:spTree></p:cSld>'
            .'</p:sld>';
    }

    /**
     * @param array<string, mixed> $shape
     */
    private function buildShapeXml(array $shape, int &$idCounter): string
    {
        $id = $idCounter++;
        $name = is_string($shape['shapeId'] ?? null) ? $shape['shapeId'] : 'shape-'.$id;
        $geometry = is_array($shape['geometry'] ?? null) ? $shape['geometry'] : [];
        $x = (int) round(((float) (is_numeric($geometry['x'] ?? null) ? $geometry['x'] : 0)) * self::EMU_PER_PX);
        $y = (int) round(((float) (is_numeric($geometry['y'] ?? null) ? $geometry['y'] : 0)) * self::EMU_PER_PX);
        $cx = (int) round(((float) (is_numeric($geometry['width'] ?? null) ? $geometry['width'] : 100)) * self::EMU_PER_PX);
        $cy = (int) round(((float) (is_numeric($geometry['height'] ?? null) ? $geometry['height'] : 40)) * self::EMU_PER_PX);
        $rotAttr = is_numeric($geometry['rotation'] ?? null)
            ? sprintf(' rot="%d"', (int) round(((float) $geometry['rotation']) * 60000))
            : '';

        $kind = $shape['kind'] ?? null;
        if ($kind === 'group' && is_array($shape['children'] ?? null)) {
            $childrenXml = [];
            foreach ($shape['children'] as $child) {
                if (is_array($child)) {
                    /** @var array<string, mixed> $typedChild */
                    $typedChild = $child;
                    $childrenXml[] = $this->buildShapeXml($typedChild, $idCounter);
                }
            }

            return '<p:grpSp>'
                .sprintf('<p:nvGrpSpPr><p:cNvPr id="%d" name="%s"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>', $id, $this->xmlEscape($name))
                .sprintf('<p:grpSpPr><a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/><a:chOff x="%d" y="%d"/><a:chExt cx="%d" cy="%d"/></a:xfrm></p:grpSpPr>', $rotAttr, $x, $y, $cx, $cy, $x, $y, $cx, $cy)
                .implode('', $childrenXml)
                .'</p:grpSp>';
        }

        if ($kind !== 'text') {
            return '';
        }

        $runsXml = [];
        $runs = is_array($shape['runs'] ?? null) ? $shape['runs'] : [];
        foreach ($runs as $run) {
            if (!is_array($run)) {
                continue;
            }
            $text = is_string($run['text'] ?? null) ? $run['text'] : '';
            $font = is_array($run['font'] ?? null) ? $run['font'] : [];
            $family = is_string($font['family'] ?? null) ? $font['family'] : 'Inter';
            $sz = (int) round(((float) (is_numeric($font['sizePt'] ?? null) ? $font['sizePt'] : 18)) * 100);
            $bAttr = ($font['bold'] ?? false) === true ? ' b="1"' : '';
            $iAttr = ($font['italic'] ?? false) === true ? ' i="1"' : '';
            $colorXml = '';
            if (is_string($font['color'] ?? null) && preg_match('/^#?([0-9a-fA-F]{6})$/', $font['color'], $m) === 1) {
                $colorXml = sprintf('<a:solidFill><a:srgbClr val="%s"/></a:solidFill>', strtoupper($m[1]));
            }
            $runsXml[] = sprintf(
                '<a:r><a:rPr lang="en-US" sz="%d"%s%s>%s<a:latin typeface="%s"/></a:rPr><a:t>%s</a:t></a:r>',
                $sz,
                $bAttr,
                $iAttr,
                $colorXml,
                $this->xmlEscape($family),
                $this->xmlEscape($text),
            );
        }

        return '<p:sp>'
            .sprintf('<p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>', $id, $this->xmlEscape($name))
            .sprintf('<p:spPr><a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>', $rotAttr, $x, $y, $cx, $cy)
            .'<p:txBody><a:bodyPr/><a:lstStyle/><a:p>'.implode('', $runsXml).'</a:p></p:txBody>'
            .'</p:sp>';
    }

    private function buildNotesXml(string $notes): string
    {
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            .'<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            .'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
            .'<p:cSld><p:spTree>'
            .'<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            .'<p:grpSpPr/>'
            .'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>'
            .'<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>'
            .$this->xmlEscape($notes)
            .'</a:t></a:r></a:p></p:txBody></p:sp>'
            .'</p:spTree></p:cSld></p:notes>';
    }

    private function xmlEscape(string $value): string
    {
        return htmlspecialchars($value, ENT_XML1 | ENT_QUOTES, 'UTF-8');
    }
}
