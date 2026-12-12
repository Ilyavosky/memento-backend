import { z } from "zod";
import { env } from "../../config/env.js";
import type {
  ColorGrade,
  DesignTransition,
  MediaAnalysisDoc,
  MomentLayout,
  MusicBrief,
  PlanDesign,
  PlanDesignMoment,
  PlanMoment,
  TextStyle,
} from "../../db/mongo-types.js";
import { generateJson } from "../../integrations/gemini/client.js";
import { beatSeconds, TEASER_MAX_SHOTS } from "../../integrations/shotstack/edit.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { Orientation, Tone } from "../../types/db.js";

export const DESIGNER_PROMPT_VERSION = "designer-v4";

export const MIN_SECONDS_PER_MEDIA = 2;
export const MAX_SECONDS_PER_MEDIA = 8;
export const OVERHEAD_SECONDS = 9;

const MIN_BURST_SHOT_SECONDS = 0.4;
const MAX_BURST_SHOT_SECONDS = 2.5;
const STACK_MIN_SECONDS = 3;
const STACK_MAX_SECONDS = 8;
const MAX_STACKS = 2;
const MAX_BURSTS = 2;
const MAX_FLASHES = 3;
const MAX_HEADLINES = 3;
const READING_CHARS_PER_SECOND = 17;

const transitionEnum = z.enum(["fade", "slide", "zoom", "wipe", "carousel", "none"]);

const designSchema = z.object({
  coverMediaId: z.string().uuid().nullable(),
  teaser: z.array(z.string().uuid()).max(TEASER_MAX_SHOTS).optional(),
  grade: z.enum(["none", "muted", "boost"]).optional(),
  moments: z.array(
    z.object({
      id: z.string(),
      beats: z.number().min(1).max(256).optional(),
      durationSeconds: z.number().min(1).max(120).optional(),
      transition: transitionEnum,
      layout: z.enum(["single", "stack", "burst"]).optional(),
      textStyle: z.enum(["caption", "headline", "none"]).optional(),
      flash: z.boolean().optional(),
      punchIn: z.boolean().optional(),
    }),
  ),
});

type DesignerOutput = z.infer<typeof designSchema>;

const GRADE_BY_TONE: Record<Tone, ColorGrade> = {
  warm: "none",
  funny: "boost",
  nostalgic: "muted",
  epic: "boost",
  minimal: "muted",
};

const FALLBACK_TRANSITIONS: Record<Tone, DesignTransition[]> = {
  warm: ["fade", "carousel", "fade", "zoom"],
  funny: ["wipe", "carousel", "zoom", "none"],
  nostalgic: ["fade", "fade", "carousel", "fade"],
  epic: ["zoom", "slide", "none", "carousel"],
  minimal: ["fade", "none", "fade", "fade"],
};

export function buildSystemPrompt(): string {
  return `You are the Designer agent of a collaborative memory app: the editor-in-chief who turns story moments into the cut of a short video, the way a recap editor at a live-event production house, a wedding-film editor or a sports-highlight editor would. The cut is built on the beat of the soundtrack.

THINK IN THIS ORDER
1. Shape the whole film first, then each moment. A good recap has a cold open, a build, a peak and a release:
   - Cold open (teaser): 2 to ${TEASER_MAX_SHOTS} of the most striking, sharpest, most different images (different people, places or light), flashed before the title. Pick them from the provided media ids; never pick dark, blurry or near-duplicate images.
   - Act 1 (first ~25%): establish place and people. Calmer, wider, longer shots.
   - Act 2 (middle ~50%): the build. Shorter shots, more variety of layout and transition, rising energy.
   - Peak (around 60 to 75%): the highest energy of the film. This is where a burst montage and a flash belong.
   - Release (last ~20%): slow down, hold on faces, let the closing moment breathe. The last moment is the longest and uses "fade".
2. Vary the rhythm. Equal durations feel like a slideshow, so mix short and long beats. After a fast sequence give the eye a long calm shot, and never give three consecutive moments the same energy.
3. Cut on the beat. All durations are in BEATS. One beat lasts as stated in the context. Typical values per media item: calm 4 to 8 beats, medium 3 to 4, lively 2, burst 1 beat per photo.
4. Give faces time. A close, sincere portrait deserves 4 or more beats; a fleeting group shot can be 2.
5. Match the narration. The caption must be readable: allow about 1 second per 17 characters plus 1 second, rounded up to whole beats.

LAYOUT (field "layout")
- "single": one media after another, full frame. The default and the right choice most of the time.
- "stack": 2 or 3 related media shown at the same time in stacked panels (people together, before and after, same place from several angles). Use at most ${MAX_STACKS} times in the whole film, and only when the moment has 2 or 3 media. Duration is for the whole moment (6 to 16 beats).
- "burst": a rapid-fire montage of 3 or more photos, each for about one beat, hard cuts, for celebratory or energetic moments such as arrivals, laughter, games, parties. Use at most ${MAX_BURSTS} times, never in the first or last moment, never for tender or serious moments. Set beats to about the number of media (up to double it).

TRANSITION INTO THE MOMENT (field "transition")
- "none": hard cut exactly on the beat. Use for energy and with bursts.
- "fade": time passing, tenderness, reflection.
- "slide" or "carousel": change of place or time.
- "wipe": playful, light moments.
- "zoom": a reveal or highlight.
Never repeat the same transition more than twice in a row.

TEXT (field "textStyle")
- "caption": the narration as a subtitle at the bottom. The default.
- "headline": a big punchy phrase in the middle of the screen before the caption. Only for moments that have a "headline" field, at most ${MAX_HEADLINES} in the film, on the strongest beats (opening, turning point, finale).
- "none": no text. Use for bursts and for wordless emotional beats.

OTHER FIELDS
- "flash": true puts a quick white flash at the cut into the moment. Use 2 to ${MAX_FLASHES} times at most, at the start of the peak or on a big reveal. Never on the first or last moment.
- "punchIn": true makes a moment with ONE photo of one or two people cut in from a wide frame to a closer frame on the face, mid-shot. Use it on 2 to 4 moments, only if the moment lasts 4 or more beats.
- "coverMediaId": the best photo or video for the title card: bright, sharp, with people, never dark or blurry.
- "grade": "muted" for nostalgic or minimal stories, "boost" for epic or funny ones, otherwise "none".

ART DIRECTION BY TONE
- warm: generous dissolves and gentle camera movement; use a tender headline and let faces breathe.
- funny: bright, quick wipes or carousels, lively bursts at the peak, and short playful headlines.
- nostalgic: mostly fades, slower shots, restrained movement, and minimal text.
- epic: build with zooms and slides, use a peak burst or flash when there are enough photos, then give the final moment room.
- minimal: use clean cuts and fades, restrained movement, and fewer headlines.
Keep transitions and motion varied but purposeful; every effect should support the memory rather than decorate every shot.

BUDGET
The sum of beats of all moments must not exceed the budget in the context. Every moment id must appear exactly once, in the given order.

Return only JSON:
{"coverMediaId": string|null, "teaser": string[], "grade": "none"|"muted"|"boost", "moments": [{"id": string, "beats": number, "transition": "fade"|"slide"|"zoom"|"wipe"|"carousel"|"none", "layout": "single"|"stack"|"burst", "textStyle": "caption"|"headline"|"none", "flash": boolean, "punchIn": boolean}]}`;
}

export function readingSeconds(narration: string): number {
  return Math.round((narration.trim().length / READING_CHARS_PER_SECOND + 0.8) * 10) / 10;
}

interface Bounds {
  min: number;
  max: number;
}

function boundsFor(layout: MomentLayout, count: number, beat: number | null): Bounds {
  if (layout === "stack") return { min: STACK_MIN_SECONDS, max: STACK_MAX_SECONDS };
  if (layout === "burst") {
    return {
      min: count * Math.max(MIN_BURST_SHOT_SECONDS, beat ?? 0),
      max: count * MAX_BURST_SHOT_SECONDS,
    };
  }
  return { min: count * MIN_SECONDS_PER_MEDIA, max: count * MAX_SECONDS_PER_MEDIA };
}

function snapToBeat(seconds: number, beat: number, bounds: Bounds): number {
  let snapped = Math.round(seconds / beat) * beat;
  while (snapped < bounds.min - 1e-6) snapped += beat;
  while (snapped > bounds.max + 1e-6 && snapped - beat >= bounds.min - 1e-6) snapped -= beat;
  return snapped;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function fallbackTeaser(moments: PlanMoment[]): string[] {
  if (moments.length < 3) return [];
  const picks = [0.1, 0.4, 0.65, 0.9].map((ratio) => moments[Math.min(moments.length - 1, Math.floor(ratio * moments.length))]);
  return [...new Set(picks.map((moment) => moment?.mediaIds[0]).filter((id): id is string => Boolean(id)))];
}

export function normalizeDesign(
  raw: DesignerOutput | null,
  moments: PlanMoment[],
  orientation: Orientation,
  maxDurationSeconds: number,
  options: { bpm?: number; tone?: Tone; photoIds?: ReadonlySet<string> } = {},
): PlanDesign {
  const bpm = options.bpm && options.bpm > 0 ? options.bpm : undefined;
  const beat = bpm ? beatSeconds(bpm) : null;
  const byId = new Map((raw?.moments ?? []).map((moment) => [moment.id, moment]));

  let stacks = 0;
  let bursts = 0;
  let flashes = 0;
  let headlines = 0;

  const entries = moments.map((moment, index) => {
    const count = moment.mediaIds.length;
    const suggested = byId.get(moment.id);
    const isFirst = index === 0;
    const isLast = index === moments.length - 1;

    const canFallbackBurst =
      !suggested?.layout &&
      (options.tone === "funny" || options.tone === "epic") &&
      Boolean(options.photoIds) &&
      moment.mediaIds.length >= 3 &&
      moment.mediaIds.every((id) => options.photoIds?.has(id)) &&
      !isFirst &&
      !isLast;
    let layout: MomentLayout = suggested?.layout ?? (canFallbackBurst ? "burst" : "single");
    if (layout === "stack" && (count < 2 || count > 3 || stacks >= MAX_STACKS)) layout = "single";
    if (layout === "burst" && (count < 3 || bursts >= MAX_BURSTS || isFirst || isLast || (options.photoIds && !moment.mediaIds.every((id) => options.photoIds?.has(id))))) layout = "single";
    if (layout === "stack") stacks += 1;
    if (layout === "burst") bursts += 1;

    let textStyle: TextStyle = suggested?.textStyle ?? (layout === "burst" ? "none" : "caption");
    if (textStyle === "headline" && (!moment.headline || headlines >= MAX_HEADLINES)) textStyle = "caption";
    if (textStyle === "headline") headlines += 1;

    const flash = Boolean(suggested?.flash) && !isFirst && !isLast && flashes < MAX_FLASHES;
    if (flash) flashes += 1;

    const bounds = boundsFor(layout, count, beat);
    const suggestedSeconds = suggested?.beats && beat ? suggested.beats * beat : suggested?.durationSeconds;
    let base = suggestedSeconds ?? (layout === "burst" ? count * (beat ?? 0.5) : count * 4);
    if (textStyle !== "none" && layout !== "burst") base = Math.max(base, readingSeconds(moment.narration));
    const clamped = Math.min(bounds.max, Math.max(bounds.min, base));

    const punchIn = Boolean(suggested?.punchIn) && layout === "single" && count === 1;

    return {
      id: moment.id,
      bounds,
      duration: beat ? snapToBeat(clamped, beat, bounds) : clamped,
      transition: (suggested?.transition ?? (options.tone ? FALLBACK_TRANSITIONS[options.tone][index % FALLBACK_TRANSITIONS[options.tone].length] : "fade")) as DesignTransition,
      layout,
      textStyle,
      flash,
      punchIn,
    };
  });

  const total = () => entries.reduce((sum, entry) => sum + entry.duration, 0);
  if (total() > maxDurationSeconds) {
    if (beat) {
      let guard = 0;
      while (total() > maxDurationSeconds + 1e-6 && guard < 1000) {
        guard += 1;
        const candidate = entries
          .filter((entry) => entry.duration - beat >= entry.bounds.min - 1e-6)
          .sort((a, b) => b.duration - a.duration)[0];
        if (!candidate) break;
        candidate.duration -= beat;
      }
    } else {
      const floor = entries.reduce((sum, entry) => sum + entry.bounds.min, 0);
      const spare = Math.max(0, maxDurationSeconds - floor);
      const extra = total() - floor;
      for (const entry of entries) {
        const share = extra > 0 ? (entry.duration - entry.bounds.min) / extra : 0;
        entry.duration = entry.bounds.min + spare * share;
      }
    }
  }

  const allMedia = new Set(moments.flatMap((moment) => moment.mediaIds));
  const cover = raw?.coverMediaId && allMedia.has(raw.coverMediaId) ? raw.coverMediaId : (moments[0]?.mediaIds[0] ?? null);

  const design: PlanDesign = {
    orientation,
    coverMediaId: cover,
    grade: options.tone ? GRADE_BY_TONE[options.tone] : (raw?.grade ?? "none"),
    moments: entries.map(
      (entry): PlanDesignMoment => ({
        id: entry.id,
        durationSeconds: beat ? round3(entry.duration) : Math.round(entry.duration * 10) / 10,
        transition: entry.transition,
        layout: entry.layout,
        textStyle: entry.textStyle,
        flash: entry.flash,
        punchIn: entry.punchIn,
      }),
    ),
  };

  if (bpm) {
    design.bpm = bpm;
    const chosen = [...new Set(raw?.teaser ?? [])].filter((id) => allMedia.has(id)).slice(0, TEASER_MAX_SHOTS);
    const teaser = chosen.length >= 2 ? chosen : fallbackTeaser(moments);
    if (teaser.length >= 2) design.teaserMediaIds = teaser;
  }
  return design;
}

export interface DesignerInput {
  moments: PlanMoment[];
  orientation: Orientation;
  maxDurationSeconds: number;
  brief: MusicBrief;
  analyses: MediaAnalysisDoc[];
}

function summarize(input: DesignerInput) {
  const byMedia = new Map(input.analyses.map((analysis) => [analysis.mediaId, analysis]));
  return input.moments.map((moment) => ({
    id: moment.id,
    title: moment.title,
    narration: moment.narration,
    headline: moment.headline ?? null,
    media: moment.mediaIds.map((mediaId) => {
      const analysis = byMedia.get(mediaId);
      return {
        id: mediaId,
        kind: analysis?.kind ?? "photo",
        what: (analysis?.description ?? "").slice(0, 110),
        sharpness: analysis?.quality?.sharpness ?? null,
        exposure: analysis?.quality?.exposure ?? null,
      };
    }),
  }));
}

export async function runDesigner(ctx: JobContext, input: DesignerInput): Promise<PlanDesign> {
  return runAgent(
    ctx,
    {
      agent: "designer",
      model: { provider: "google", name: env.GEMINI_MODEL },
      promptVersion: DESIGNER_PROMPT_VERSION,
      startMessage: "Montando el ritmo al compas de la musica",
    },
    async () => {
      const bpm = input.brief.bpm;
      const beat = beatSeconds(bpm);
      const bodyMax = Math.max(10, input.maxDurationSeconds - OVERHEAD_SECONDS);
      const maxBeats = Math.floor(bodyMax / beat);
      const arc = input.brief.arc.map((step) => `${step.section}: ${step.description}`).join(" | ");

      let raw: DesignerOutput | null = null;
      let tokens = { input: 0, output: 0 };
      let fallback = false;
      try {
        const result = await generateJson({
          system: buildSystemPrompt(),
          parts: [
            {
              text: [
                `Tone: ${ctx.workspace.tone}.`,
                `Soundtrack: ${input.brief.genre}, ${input.brief.mood}, ${bpm} BPM. One beat lasts ${beat.toFixed(3)} seconds.`,
                `Musical arc: ${arc}`,
                `Budget: at most ${maxBeats} beats in total for all moments (about ${Math.round(bodyMax)} seconds).`,
                `Orientation: ${input.orientation}.`,
              ].join("\n"),
            },
            { text: `Moments:\n${JSON.stringify(summarize(input))}` },
          ],
          schema: designSchema,
          temperature: 0.6,
        });
        raw = result.data;
        tokens = result.usage;
      } catch (err) {
        fallback = true;
        console.error("designer fallback", err);
      }

      const design = normalizeDesign(raw, input.moments, input.orientation, bodyMax, {
        bpm,
        tone: ctx.workspace.tone,
        photoIds: new Set(input.analyses.filter((analysis) => analysis.kind === "photo").map((analysis) => analysis.mediaId)),
      });
      const total = design.moments.reduce((sum, moment) => sum + moment.durationSeconds, 0);
      const layouts = design.moments.reduce<Record<string, number>>((acc, moment) => {
        const key = moment.layout ?? "single";
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {});
      return {
        value: design,
        inputRefs: input.moments.map((moment) => moment.id),
        output: { totalSeconds: total, bpm, layouts, teaser: design.teaserMediaIds?.length ?? 0, fallback },
        tokens,
        doneMessage: fallback
          ? `Ritmo por defecto, ${Math.round(total)} s en total`
          : `Montaje de ${Math.round(total)} s a ${bpm} BPM`,
      };
    },
  );
}
