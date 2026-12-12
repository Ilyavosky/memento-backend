import { z } from "zod";
import { env } from "../../config/env.js";
import type { ArtDirection, MediaAnalysisDoc, PlanMoment } from "../../db/mongo-types.js";
import { generateJson } from "../../integrations/gemini/client.js";
import {
  DEFAULT_STICKERS,
  MEMENTO_PALETTE,
  defaultArtDirection,
  sanitizeStickerMarkup,
} from "../../lib/visual-theme.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";

export const ART_DIRECTOR_PROMPT_VERSION = "art-director-v1";

const ALLOWED_ACCENTS = new Set<string>([
  MEMENTO_PALETTE.pink,
  MEMENTO_PALETTE.coral,
  MEMENTO_PALETTE.yellow,
  MEMENTO_PALETTE.cyan,
  MEMENTO_PALETTE.ink,
]);

const ALLOWED_DISPLAY_FONTS = new Set([
  "Fraunces",
  "Bricolage Grotesque",
  "Instrument Serif",
  "Unbounded",
  "Syne",
]);

const ALLOWED_HAND_FONTS = new Set(["Caveat", "Instrument Serif", "Syne"]);

const artDirectionSchema = z.object({
  style: z.enum(["scrapbook", "editorial", "film35mm", "poster", "minimal-grid"]),
  displayFont: z.string().min(2).max(40),
  handFont: z.string().min(2).max(40),
  primaryAccent: z.string().min(4).max(16),
  secondaryAccent: z.string().min(4).max(16),
  tertiaryAccent: z.string().min(4).max(16),
  albumSubtitle: z.string().min(4).max(80),
  moodTags: z.array(z.string().min(2).max(24)).min(2).max(4),
  stickers: z
    .array(
      z.object({
        id: z.string().min(1).max(32),
        name: z.string().min(2).max(40),
        label: z.string().min(1).max(18),
        accentColor: z.string().min(4).max(16),
        svgMarkup: z.string().min(15).max(2400),
      }),
    )
    .min(2)
    .max(4),
  moments: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        handwrittenNote: z.string().min(2).max(36),
        highlightPhrase: z.string().min(1).max(28),
      }),
    )
    .max(30),
});

const SYSTEM_PROMPT = `You are the Art Director & Illustrator agent of Memento, an editorial collaborative memory studio.
Your job is to craft a cohesive, playful, high-craft visual direction and custom vector stickers inspired directly by what is visible in the group's photos and story — never generic corporate templates.

STRICT BRAND PALETTE (use ONLY these hex colors for accents and sticker fills/strokes):
- Ink: #0C090D
- Raspberry Pink: #E01A4F
- Coral: #F15946
- Sunny Yellow: #F9C22E
- Cyan: #53B3CB
- White/Cream highlights: #FFFFFF or #FFF8F1

EXPRESSIVE TYPOGRAPHY (choose playful, distinct pairings from these EXACT names):
- displayFont MUST be one of: "Fraunces", "Bricolage Grotesque", "Instrument Serif", "Unbounded", "Syne"
- handFont MUST be one of: "Caveat", "Instrument Serif", "Syne"
Recommended pairings:
- warm -> displayFont "Fraunces", handFont "Caveat", style "scrapbook" or "editorial"
- funny -> displayFont "Bricolage Grotesque" or "Syne", handFont "Caveat", style "scrapbook" or "poster"
- nostalgic -> displayFont "Instrument Serif", handFont "Caveat", style "film35mm"
- epic -> displayFont "Unbounded", handFont "Syne", style "poster"
- minimal -> displayFont "Syne" or "Bricolage Grotesque", handFont "Instrument Serif", style "minimal-grid"

BESPOKE SVG STICKERS / DOODLES (field "stickers", 3 to 4 items):
- Look closely at the concrete subjects in the photos/tags (e.g. beach waves, jet ski, pug dog, tabby cat, dinner plates, palm tree, bonfire, guitar, mountains, coffee cup, polaroid camera, cocktail, stars, compass).
- Draw 3 to 4 charming, recognizable, clean minimalist editorial doodle/sticker icons directly inspired by THOSE subjects!
- Coordinate box is 0 0 80 80 (keep all coordinates cleanly inside 8..72 so nothing clips).
- svgMarkup MUST contain ONLY inner SVG elements (<g>, <path>, <circle>, <ellipse>, <rect>, <line>, <polyline>, <polygon>) — NO <svg> wrapper, NO <text>, NO <script>, NO external refs.
- Use bold, crisp strokes (stroke-width="2.5" to "3.5", stroke-linecap="round", stroke-linejoin="round") with #0C090D outlines and fills from the Memento palette (#F9C22E, #F15946, #E01A4F, #53B3CB, #FFFFFF).

PER-MOMENT HANDWRITTEN NOTES & CAPTION HIGHLIGHTS (field "moments"):
- All Spanish! Never invent dates, names, or places not present in the input.
- handwrittenNote: 2 to 5 punchy, playful words written like a marker note at the bottom of a Polaroid (max 34 chars, e.g. "Pura adrenalina en el mar", "Mirada de jefe absoluto").
- highlightPhrase: 1 to 3 consecutive exact words copied from that moment's narration that deserve a colorful highlight pill in the kinetic video subtitles.

Return ONLY valid JSON:
{"style":"scrapbook"|"editorial"|"film35mm"|"poster"|"minimal-grid","displayFont":string,"handFont":string,"primaryAccent":string,"secondaryAccent":string,"tertiaryAccent":string,"albumSubtitle":string,"moodTags":string[],"stickers":[{"id":string,"name":string,"label":string,"accentColor":string,"svgMarkup":string}],"moments":[{"id":string,"handwrittenNote":string,"highlightPhrase":string}]}`;

function safeAccent(color: string, fallback: string): string {
  const upper = color.trim().toUpperCase();
  return ALLOWED_ACCENTS.has(upper) ? upper : fallback;
}

export interface ArtDirectorInput {
  title: string;
  moments: PlanMoment[];
  analyses: MediaAnalysisDoc[];
}

export async function runArtDirector(ctx: JobContext, input: ArtDirectorInput): Promise<ArtDirection> {
  return runAgent(
    ctx,
    {
      agent: "designer",
      model: { provider: "google", name: env.GEMINI_MODEL },
      promptVersion: ART_DIRECTOR_PROMPT_VERSION,
      startMessage: "Diseñando dirección de arte, tipografías y stickers a medida",
    },
    async () => {
      const base = defaultArtDirection(ctx.workspace.tone);
      const fallbackNotes = Object.fromEntries(
        input.moments.map((moment) => [moment.id, (moment.headline || moment.title).slice(0, 34)]),
      );

      let tokens = { input: 0, output: 0 };
      let fallback = false;
      let direction: ArtDirection = { ...base, momentNotes: fallbackNotes };

      try {
        const byId = new Map(input.analyses.map((item) => [item.mediaId, item]));
        const momentSummary = input.moments.map((moment) => ({
          id: moment.id,
          title: moment.title,
          headline: moment.headline ?? null,
          narration: moment.narration,
          visuals: moment.mediaIds.map((mediaId) => {
            const analysis = byId.get(mediaId);
            return {
              description: (analysis?.description ?? "").slice(0, 140),
              tags: (analysis?.tags ?? []).slice(0, 8),
            };
          }),
        }));

        const result = await generateJson({
          system: SYSTEM_PROMPT,
          parts: [
            {
              text: [
                `Workspace tone: ${ctx.workspace.tone}`,
                `Story title: ${input.title}`,
                `Workspace description: ${ctx.workspace.description ?? "Sin descripción"}`,
                `Privacy: showDates=${ctx.workspace.settings.showDates === true}, showLocations=${ctx.workspace.settings.showLocations === true}`,
              ].join("\n"),
            },
            { text: `Moments & detected visuals:\n${JSON.stringify(momentSummary)}` },
          ],
          schema: artDirectionSchema,
          temperature: 0.75,
        });

        tokens = result.usage;
        const raw = result.data;
        const safeStickers = raw.stickers
          .map((sticker, index) => {
            const safe = sanitizeStickerMarkup(sticker.svgMarkup);
            if (!safe) return null;
            return {
              id: sticker.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 28) || `sticker-${index + 1}`,
              name: sticker.name.trim().slice(0, 40),
              label: sticker.label.trim().slice(0, 18),
              accentColor: safeAccent(sticker.accentColor, base.primaryAccent),
              svgMarkup: safe,
            };
          })
          .filter((item): item is NonNullable<typeof item> => Boolean(item));

        const momentNotes: Record<string, string> = { ...fallbackNotes };
        const captionHighlights: Record<string, string> = {};
        for (const item of raw.moments) {
          if (item.handwrittenNote.trim()) momentNotes[item.id] = item.handwrittenNote.trim().slice(0, 36);
          if (item.highlightPhrase.trim()) captionHighlights[item.id] = item.highlightPhrase.trim().slice(0, 28);
        }

        direction = {
          ...base,
          style: raw.style,
          displayFont: ALLOWED_DISPLAY_FONTS.has(raw.displayFont) ? raw.displayFont : base.displayFont,
          handFont: ALLOWED_HAND_FONTS.has(raw.handFont) ? raw.handFont : base.handFont,
          primaryAccent: safeAccent(raw.primaryAccent, base.primaryAccent),
          secondaryAccent: safeAccent(raw.secondaryAccent, base.secondaryAccent),
          tertiaryAccent: safeAccent(raw.tertiaryAccent, base.tertiaryAccent),
          albumSubtitle: raw.albumSubtitle.trim().toUpperCase().slice(0, 72),
          moodTags: raw.moodTags.map((tag) => tag.trim().slice(0, 22)).filter(Boolean).slice(0, 4),
          stickerSet: safeStickers.length >= 2 ? safeStickers : DEFAULT_STICKERS[ctx.workspace.tone],
          momentNotes,
          captionHighlights,
        };
      } catch (err) {
        fallback = true;
        console.warn("art-director fallback:", err instanceof Error ? err.message : err);
      }

      return {
        value: direction,
        inputRefs: input.moments.map((moment) => moment.id),
        output: {
          style: direction.style,
          displayFont: direction.displayFont,
          handFont: direction.handFont,
          stickers: direction.stickerSet.map((sticker) => sticker.name),
          fallback,
        },
        tokens,
        doneMessage: fallback
          ? `Dirección de arte lista (${direction.style} · ${direction.displayFont})`
          : `Dirección de arte lista: estilo ${direction.style}, fuente ${direction.displayFont} + ${direction.stickerSet.length} stickers a medida`,
      };
    },
  );
}
