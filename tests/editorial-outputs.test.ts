import { describe, expect, it } from "vitest";
import { buildEditorialCollageSvg } from "../src/lib/collage-generator.js";
import { buildAlbumCoverSvg } from "../src/lib/cover-generator.js";
import { defaultArtDirection, getBrandMarkDataUri, renderSvgToPng, sanitizeStickerMarkup } from "../src/lib/visual-theme.js";
import type { PlanMoment } from "../src/db/mongo-types.js";

// Tiny valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const moments: PlanMoment[] = [
  { id: "m1", title: "Arranque", headline: "TODO EMPEZÓ", startsAt: null, mediaIds: ["11111111-1111-4111-8111-111111111111"], narration: "Llegamos temprano con las mochilas listas.", sources: [], uncertainFields: [] },
  { id: "m2", title: "Atardecer", headline: "LUZ DORADA", startsAt: null, mediaIds: ["22222222-2222-4222-8222-222222222222"], narration: "El cielo pintó todo de coral y amarillo.", sources: [], uncertainFields: [] },
];

describe("editorial collage and cover generators", () => {
  it("renders valid SVGs without empty grid gaps for 1 through 9 photos", () => {
    for (let count = 1; count <= 9; count += 1) {
      const photos = Array.from({ length: count }, (_, idx) => ({
        id: `00000000-0000-4000-8000-00000000000${idx + 1}`,
        mimeType: "image/png",
        bytes: TINY_PNG,
        caption: `Momento ${idx + 1}`,
        chapterIndex: idx % moments.length,
      }));
      const svg = buildEditorialCollageSvg({
        title: "Un viaje inolvidable",
        tone: "funny",
        photos,
        moments,
        artDirection: defaultArtDirection("funny"),
        bpm: 118,
      });
      expect(svg).toContain("<svg");
      expect(svg).toContain("Un viaje inolvidable");
      expect(svg).toContain("@font-face");
      const brandUri = getBrandMarkDataUri();
      expect(brandUri).toBeTruthy();
      expect(svg).toContain(brandUri!);
      expect((svg.match(/<image /g) ?? []).length).toBe(count + 1);
    }
  });

  it("rasterizes collage and album cover SVGs cleanly with bundled fonts", () => {
    const art = defaultArtDirection("warm");
    const collageSvg = buildEditorialCollageSvg({
      title: "Verano juntos",
      tone: "warm",
      photos: [
        { id: "1", mimeType: "image/png", bytes: TINY_PNG, caption: "En la playa", chapterIndex: 0 },
        { id: "2", mimeType: "image/png", bytes: TINY_PNG, caption: "Fogata", chapterIndex: 1 },
      ],
      moments,
      artDirection: art,
    });
    const png = renderSvgToPng(collageSvg, 400);
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");

    const coverSvg = buildAlbumCoverSvg({
      title: "Verano juntos",
      tone: "warm",
      coverPhoto: { mimeType: "image/png", bytes: TINY_PNG },
      moments,
      artDirection: art,
      musicBrief: {
        genre: "indie-folk",
        mood: "warm",
        bpm: 96,
        key: "G major",
        instruments: ["guitar"],
        arc: [],
        avoid: [],
        vocals: false,
        userRequest: null,
      },
    });
    const coverPng = renderSvgToPng(coverSvg, 400);
    expect(coverPng.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("sanitizes bespoke SVG stickers strictly against unsafe tags", () => {
    expect(sanitizeStickerMarkup('<circle cx="40" cy="40" r="20" fill="#F9C22E"/>')).toContain("<circle");
    expect(sanitizeStickerMarkup('<script>alert(1)</script><path d="M0 0L10 10"/>')).toBe('<path d="M0 0L10 10"/>');
    expect(sanitizeStickerMarkup('<foreignObject>bad</foreignObject>')).toBeNull();
  });
});
