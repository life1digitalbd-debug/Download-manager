import { strFromU8, unzlibSync, unzipSync, zlibSync } from 'fflate';

export interface SvgaLayout {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SvgaTransform {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export interface SvgaRgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface SvgaShapeStyle {
  fill?: SvgaRgbaColor;
  stroke?: SvgaRgbaColor;
  strokeWidth?: number;
  lineCap?: string;
  lineJoin?: string;
  miterLimit?: number;
  lineDash?: number[];
}

export interface SvgaShape {
  type: 'shape' | 'rect' | 'ellipse' | 'keep';
  d?: string;
  rect?: { x: number; y: number; width: number; height: number; cornerRadius: number };
  ellipse?: { x: number; y: number; radiusX: number; radiusY: number };
  styles?: SvgaShapeStyle;
  transform?: SvgaTransform;
}

export interface SvgaFrame {
  alpha: number;
  layout: SvgaLayout;
  transform: SvgaTransform;
  clipPath?: string;
  shapes?: SvgaShape[];
}

export interface SvgaSprite {
  imageKey: string;
  matteKey?: string;
  frames: SvgaFrame[];
}

export interface SvgaAssetInfo {
  key: string;
  byteLength: number;
  format: 'PNG' | 'JPEG' | 'WebP' | 'GIF' | 'MP3/Audio' | 'Unknown';
  isAudio: boolean;
}

export interface SvgaAudio {
  audioKey: string;
  startFrame: number;
  endFrame: number;
  startTime: number;
  totalTime: number;
}

export interface SvgaEncodeAudioInput {
  key?: string;
  mp3Bytes: Uint8Array;
  startFrame?: number;
  endFrame?: number;
  startTime?: number;
  totalTime?: number;
}

export interface ParsedSvgaMovie {
  version: string;
  containerFormat: 'svga2-zlib-protobuf' | 'svga1-zip-spec';
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  images: Map<string, Uint8Array>;
  sprites: SvgaSprite[];
  audios: SvgaAudio[];
  audioKeys: string[];
  assetMetadata: SvgaAssetInfo[];
  totalShapeCount: number;
  clipPathCount: number;
  matteSpriteCount: number;
  compressedSize: number;
  uncompressedSize: number;
}

export interface SvgaCheckReport {
  valid: boolean;
  detectedSignature: string;
  movie?: ParsedSvgaMovie;
  error?: string;
  warnings: string[];
}

export interface SvgaEncodeOptions {
  width: number;
  height: number;
  fps: number;
  frames: Uint8Array[];
  minStaticFrames?: number;
  audios?: SvgaEncodeAudioInput[];
  compressFn?: (input: Uint8Array) => Uint8Array;
  skipVerifyParse?: boolean;
}

export interface SvgaEncodeResult {
  svgaBytes: Uint8Array;
  movie: ParsedSvgaMovie;
}

class ProtoWriter {
  private chunks: Uint8Array[] = [];
  private totalLength = 0;

  private pushChunk(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.totalLength += chunk.length;
  }

  writeVarint(value: number): void {
    const out: number[] = [];
    let v = value >>> 0;
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(v);
    this.pushChunk(new Uint8Array(out));
  }

  writeTag(fieldNumber: number, wireType: 0 | 2 | 5): void {
    this.writeVarint((fieldNumber << 3) | wireType);
  }

  writeInt32(fieldNumber: number, value: number): void {
    this.writeTag(fieldNumber, 0);
    this.writeVarint(value);
  }

  writeFloat(fieldNumber: number, value: number): void {
    this.writeTag(fieldNumber, 5);
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setFloat32(0, value, true);
    this.pushChunk(bytes);
  }

  writeBytes(fieldNumber: number, bytes: Uint8Array): void {
    this.writeTag(fieldNumber, 2);
    this.writeVarint(bytes.length);
    this.pushChunk(bytes);
  }

  writeString(fieldNumber: number, value: string): void {
    const encoded = new TextEncoder().encode(value);
    this.writeBytes(fieldNumber, encoded);
  }

  toUint8Array(): Uint8Array {
    const result = new Uint8Array(this.totalLength);
    let offset = 0;
    for (let i = 0; i < this.chunks.length; i += 1) {
      const c = this.chunks[i];
      result.set(c, offset);
      offset += c.length;
    }
    return result;
  }
}

class ProtoReader {
  private readonly data: Uint8Array;
  private pos = 0;
  private view: DataView;

  constructor(data: Uint8Array) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get eof(): boolean {
    return this.pos >= this.data.length;
  }

  readVarint(): number {
    let result = 0;
    let shift = 0;
    while (this.pos < this.data.length) {
      const b = this.data[this.pos];
      this.pos += 1;
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        return result >>> 0;
      }
      shift += 7;
      if (shift > 35) throw new Error('Malformed protobuf varint');
    }
    throw new Error('Unexpected EOF reading varint');
  }

  readTag(): { fieldNumber: number; wireType: number } {
    const key = this.readVarint();
    return {
      fieldNumber: key >>> 3,
      wireType: key & 0x07,
    };
  }

  readFloat(): number {
    if (this.pos + 4 > this.data.length) {
      throw new Error('Unexpected EOF reading float32');
    }
    const val = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return val;
  }

  readBytes(): Uint8Array {
    const len = this.readVarint();
    if (this.pos + len > this.data.length) {
      throw new Error('Unexpected EOF reading length-delimited field');
    }
    const slice = this.data.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readString(): string {
    return new TextDecoder().decode(this.readBytes());
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarint();
        break;
      case 1:
        this.pos = Math.min(this.data.length, this.pos + 8);
        break;
      case 2: {
        const len = this.readVarint();
        this.pos = Math.min(this.data.length, this.pos + len);
        break;
      }
      case 5:
        this.pos = Math.min(this.data.length, this.pos + 4);
        break;
      default:
        throw new Error(`Unsupported protobuf wireType ${wireType}`);
    }
  }
}

function hashBytes(bytes: Uint8Array): string {
  let h = 2166136261;
  const step = Math.max(1, Math.floor(bytes.length / 512));
  for (let i = 0; i < bytes.length; i += step) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return `${bytes.length}_${(h >>> 0).toString(16)}`;
}

function encodeLayout(layout: SvgaLayout): Uint8Array {
  const w = new ProtoWriter();
  w.writeFloat(1, layout.x);
  w.writeFloat(2, layout.y);
  w.writeFloat(3, layout.width);
  w.writeFloat(4, layout.height);
  return w.toUint8Array();
}

function encodeIdentityTransform(): Uint8Array {
  const w = new ProtoWriter();
  w.writeFloat(1, 1);
  w.writeFloat(2, 0);
  w.writeFloat(3, 0);
  w.writeFloat(4, 1);
  w.writeFloat(5, 0);
  w.writeFloat(6, 0);
  return w.toUint8Array();
}

function encodeFrame(visible: boolean, width: number, height: number): Uint8Array {
  const w = new ProtoWriter();
  w.writeFloat(1, visible ? 1 : 0);
  w.writeBytes(2, encodeLayout(visible ? { x: 0, y: 0, width, height } : { x: 0, y: 0, width: 0, height: 0 }));
  w.writeBytes(3, encodeIdentityTransform());
  return w.toUint8Array();
}

export function sanitizeSvgaFilename(rawName: string): string {
  const trimmed = (rawName || 'animation')
    .trim()
    .split('?')[0]
    .split('#')[0]
    .split('/')
    .pop() || 'animation';
  const cleaned = trimmed
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim() || 'animation';
  const withoutExt = cleaned.replace(/\.(png|jpe?g|webp|gif|apng|svg|mp4|webm|mov|ogv|svga|bin)$/i, '');
  const base = (withoutExt || 'animation').slice(0, 96);
  return `${base}.svga`;
}

export function encodeSvga20Binary(options: SvgaEncodeOptions): SvgaEncodeResult {
  if (
    !Number.isFinite(options.width) ||
    !Number.isFinite(options.height) ||
    options.width <= 0 ||
    options.height <= 0
  ) {
    throw new Error('Invalid SVGA canvas dimensions.');
  }
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  const rawFps = Number.isFinite(options.fps) ? options.fps : 15;
  const fps = Math.max(1, Math.min(60, Math.round(rawFps || 15)));
  const frames = options.frames;

  if (!frames || frames.length === 0) {
    throw new Error('At least one frame is required to build an SVGA file.');
  }

  // Deduplicate identical frames by content hash + byte equality
  const uniqueImages: Array<{ key: string; bytes: Uint8Array }> = [];
  const frameKeys: string[] = [];
  const hashBuckets = new Map<string, number[]>();

  for (let i = 0; i < frames.length; i += 1) {
    const frameBytes = frames[i];
    if (!frameBytes || frameBytes.length < 8) {
      throw new Error(`Frame ${i + 1} has empty image data.`);
    }
    const fmtCheck = detectAssetFormat(frameBytes);
    if (fmtCheck.isAudio || fmtCheck.format === 'Unknown') {
      throw new Error(`Frame ${i + 1} is not a valid PNG, JPEG, WebP, or GIF image.`);
    }
    const sig = hashBytes(frameBytes);
    const bucket = hashBuckets.get(sig) || [];
    let matchedKey: string | null = null;

    for (const candidateIdx of bucket) {
      const existing = uniqueImages[candidateIdx].bytes;
      if (existing.length === frameBytes.length) {
        let same = true;
        for (let b = 0; b < existing.length; b += 1) {
          if (existing[b] !== frameBytes[b]) {
            same = false;
            break;
          }
        }
        if (same) {
          matchedKey = uniqueImages[candidateIdx].key;
          break;
        }
      }
    }

    if (!matchedKey) {
      const idx = uniqueImages.length;
      const key = `img_${idx}`;
      uniqueImages.push({ key, bytes: frameBytes });
      bucket.push(idx);
      hashBuckets.set(sig, bucket);
      matchedKey = key;
    }

    frameKeys.push(matchedKey);
  }

  // Static 1-frame sources often fail third-party SVGA uploaders that require >= 0.5s or >= 2 frames.
  // Repeating the single deduplicated image key adds <200 bytes and zero extra bitmap memory.
  const minStatic = Math.max(1, Math.min(60, Math.round(options.minStaticFrames || 1)));
  if (frames.length === 1 && minStatic > 1) {
    const onlyKey = frameKeys[0];
    while (frameKeys.length < minStatic) {
      frameKeys.push(onlyKey);
    }
  }

  // MovieParams (field 2 of MovieEntity)
  const paramsWriter = new ProtoWriter();
  paramsWriter.writeFloat(1, width);
  paramsWriter.writeFloat(2, height);
  paramsWriter.writeInt32(3, fps);
  paramsWriter.writeInt32(4, frameKeys.length);

  // MovieEntity
  const movieWriter = new ProtoWriter();
  movieWriter.writeString(1, '2.0');
  movieWriter.writeBytes(2, paramsWriter.toUint8Array());

  // Prepare optional AudioEntity entries (MP3 bytes stored in MovieEntity.images + registered in MovieEntity.audios)
  const audioEntries: Array<{
    audioKey: string;
    mp3Bytes: Uint8Array;
    startFrame: number;
    endFrame: number;
    startTime: number;
    totalTime: number;
  }> = [];

  if (options.audios && options.audios.length > 0) {
    const defaultTotalMs = Math.max(1, Math.round((frameKeys.length / fps) * 1000));
    options.audios.forEach((audio, idx) => {
      if (!audio.mp3Bytes || audio.mp3Bytes.length < 32) return;
      const rawKey = (audio.key || `audio_${idx}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_') || `audio_${idx}`;
      const audioKey = uniqueImages.some((u) => u.key === rawKey) || audioEntries.some((a) => a.audioKey === rawKey)
        ? `audio_${idx}_${Date.now().toString(36)}`
        : rawKey;
      const startFrame = Math.max(0, Math.min(frameKeys.length - 1, Math.round(audio.startFrame ?? 0)));
      const endFrame = Math.max(
        startFrame + 1,
        Math.min(frameKeys.length, Math.round(audio.endFrame ?? frameKeys.length))
      );
      const startTime = Math.max(0, Math.round(audio.startTime ?? 0));
      const totalTime = Math.max(1, Math.round(audio.totalTime ?? defaultTotalMs));
      audioEntries.push({
        audioKey,
        mp3Bytes: audio.mp3Bytes,
        startFrame,
        endFrame,
        startTime,
        totalTime,
      });
    });
  }

  // map<string, bytes> images (field 3): sprite bitmaps + audio MP3 payloads
  for (const img of uniqueImages) {
    const entry = new ProtoWriter();
    entry.writeString(1, img.key);
    entry.writeBytes(2, img.bytes);
    movieWriter.writeBytes(3, entry.toUint8Array());
  }
  for (const audio of audioEntries) {
    const entry = new ProtoWriter();
    entry.writeString(1, audio.audioKey);
    entry.writeBytes(2, audio.mp3Bytes);
    movieWriter.writeBytes(3, entry.toUint8Array());
  }

  // repeated SpriteEntity sprites (field 4)
  for (const img of uniqueImages) {
    const sprite = new ProtoWriter();
    sprite.writeString(1, img.key);
    for (let fIdx = 0; fIdx < frameKeys.length; fIdx += 1) {
      sprite.writeBytes(2, encodeFrame(frameKeys[fIdx] === img.key, width, height));
    }
    movieWriter.writeBytes(4, sprite.toUint8Array());
  }

  // repeated AudioEntity audios (field 5)
  for (const audio of audioEntries) {
    const audioWriter = new ProtoWriter();
    audioWriter.writeString(1, audio.audioKey);
    audioWriter.writeInt32(2, audio.startFrame);
    audioWriter.writeInt32(3, audio.endFrame);
    audioWriter.writeInt32(4, audio.startTime);
    audioWriter.writeInt32(5, audio.totalTime);
    movieWriter.writeBytes(5, audioWriter.toUint8Array());
  }

  const protoBytes = movieWriter.toUint8Array();
  // Use standard zlib level 6 so every SVGA 2.0 binary starts with universal 0x78 0x9C header
  // expected by strict web uploaders, SVGAPlayer-Web, and thumbnail auto-capturers.
  const svgaBytes = options.compressFn
    ? options.compressFn(protoBytes)
    : zlibSync(protoBytes, { level: 6 });

  if (options.skipVerifyParse) {
    return {
      svgaBytes,
      movie: {
        version: '2.0',
        containerFormat: 'svga2-zlib-protobuf',
        width,
        height,
        fps,
        frameCount: frameKeys.length,
        images: new Map(),
        sprites: [],
        audios: audioEntries.map((a) => ({
          audioKey: a.audioKey,
          startFrame: a.startFrame,
          endFrame: a.endFrame,
          startTime: a.startTime,
          totalTime: a.totalTime,
        })),
        audioKeys: audioEntries.map((a) => a.audioKey),
        assetMetadata: [],
        totalShapeCount: 0,
        clipPathCount: 0,
        matteSpriteCount: 0,
        compressedSize: svgaBytes.byteLength,
        uncompressedSize: protoBytes.byteLength,
      },
    };
  }

  const verifiedMovie = parseSvgaBinary(svgaBytes);
  return {
    svgaBytes,
    movie: verifiedMovie,
  };
}

function detectAssetFormat(bytes: Uint8Array): { format: SvgaAssetInfo['format']; isAudio: boolean } {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { format: 'PNG', isAudio: false };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { format: 'JPEG', isAudio: false };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { format: 'WebP', isAudio: false };
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { format: 'GIF', isAudio: false };
  }
  if (
    (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  ) {
    return { format: 'MP3/Audio', isAudio: true };
  }
  return { format: 'Unknown', isAudio: false };
}

function parseLayout(bytes: Uint8Array): SvgaLayout {
  const r = new ProtoReader(bytes);
  const layout: SvgaLayout = { x: 0, y: 0, width: 0, height: 0 };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 5) layout.x = r.readFloat();
    else if (fieldNumber === 2 && wireType === 5) layout.y = r.readFloat();
    else if (fieldNumber === 3 && wireType === 5) layout.width = r.readFloat();
    else if (fieldNumber === 4 && wireType === 5) layout.height = r.readFloat();
    else r.skipField(wireType);
  }
  return layout;
}

function parseTransform(bytes: Uint8Array): SvgaTransform {
  const r = new ProtoReader(bytes);
  const t: SvgaTransform = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 5) t.a = r.readFloat();
    else if (fieldNumber === 2 && wireType === 5) t.b = r.readFloat();
    else if (fieldNumber === 3 && wireType === 5) t.c = r.readFloat();
    else if (fieldNumber === 4 && wireType === 5) t.d = r.readFloat();
    else if (fieldNumber === 5 && wireType === 5) t.tx = r.readFloat();
    else if (fieldNumber === 6 && wireType === 5) t.ty = r.readFloat();
    else r.skipField(wireType);
  }
  return t;
}

function parseRgbaColor(bytes: Uint8Array): SvgaRgbaColor {
  const r = new ProtoReader(bytes);
  const color: SvgaRgbaColor = { r: 0, g: 0, b: 0, a: 1 };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 5) color.r = r.readFloat();
    else if (fieldNumber === 2 && wireType === 5) color.g = r.readFloat();
    else if (fieldNumber === 3 && wireType === 5) color.b = r.readFloat();
    else if (fieldNumber === 4 && wireType === 5) color.a = r.readFloat();
    else r.skipField(wireType);
  }
  return color;
}

function parseShapeStyle(bytes: Uint8Array): SvgaShapeStyle {
  const r = new ProtoReader(bytes);
  const style: SvgaShapeStyle = {};
  const dash = [0, 0, 0];
  let hasDash = false;

  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 2) style.fill = parseRgbaColor(r.readBytes());
    else if (fieldNumber === 2 && wireType === 2) style.stroke = parseRgbaColor(r.readBytes());
    else if (fieldNumber === 3 && wireType === 5) style.strokeWidth = r.readFloat();
    else if (fieldNumber === 4 && wireType === 0) {
      const cap = r.readVarint();
      style.lineCap = cap === 1 ? 'round' : cap === 2 ? 'square' : 'butt';
    } else if (fieldNumber === 5 && wireType === 0) {
      const join = r.readVarint();
      style.lineJoin = join === 1 ? 'round' : join === 2 ? 'bevel' : 'miter';
    } else if (fieldNumber === 6 && wireType === 5) style.miterLimit = r.readFloat();
    else if (fieldNumber === 7 && wireType === 5) {
      dash[0] = r.readFloat();
      hasDash = true;
    } else if (fieldNumber === 8 && wireType === 5) {
      dash[1] = r.readFloat();
      hasDash = true;
    } else if (fieldNumber === 9 && wireType === 5) {
      dash[2] = r.readFloat();
      hasDash = true;
    } else {
      r.skipField(wireType);
    }
  }

  if (hasDash && (dash[0] > 0 || dash[1] > 0)) {
    style.lineDash = [Math.max(0, dash[0]), Math.max(0, dash[1])];
  }
  return style;
}

function parseShapeEntity(bytes: Uint8Array): SvgaShape {
  const r = new ProtoReader(bytes);
  let type: SvgaShape['type'] = 'shape';
  let d: string | undefined;
  let rect: SvgaShape['rect'];
  let ellipse: SvgaShape['ellipse'];
  let styles: SvgaShapeStyle | undefined;
  let transform: SvgaTransform | undefined;

  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 0) {
      const val = r.readVarint();
      type = val === 1 ? 'rect' : val === 2 ? 'ellipse' : val === 3 ? 'keep' : 'shape';
    } else if (fieldNumber === 2 && wireType === 2) {
      const ar = new ProtoReader(r.readBytes());
      while (!ar.eof) {
        const at = ar.readTag();
        if (at.fieldNumber === 1 && at.wireType === 2) d = ar.readString();
        else ar.skipField(at.wireType);
      }
    } else if (fieldNumber === 3 && wireType === 2) {
      const rr = new ProtoReader(r.readBytes());
      const nextRect = { x: 0, y: 0, width: 0, height: 0, cornerRadius: 0 };
      while (!rr.eof) {
        const rt = rr.readTag();
        if (rt.fieldNumber === 1 && rt.wireType === 5) nextRect.x = rr.readFloat();
        else if (rt.fieldNumber === 2 && rt.wireType === 5) nextRect.y = rr.readFloat();
        else if (rt.fieldNumber === 3 && rt.wireType === 5) nextRect.width = rr.readFloat();
        else if (rt.fieldNumber === 4 && rt.wireType === 5) nextRect.height = rr.readFloat();
        else if (rt.fieldNumber === 5 && rt.wireType === 5) nextRect.cornerRadius = rr.readFloat();
        else rr.skipField(rt.wireType);
      }
      rect = nextRect;
    } else if (fieldNumber === 4 && wireType === 2) {
      const er = new ProtoReader(r.readBytes());
      const nextEllipse = { x: 0, y: 0, radiusX: 0, radiusY: 0 };
      while (!er.eof) {
        const et = er.readTag();
        if (et.fieldNumber === 1 && et.wireType === 5) nextEllipse.x = er.readFloat();
        else if (et.fieldNumber === 2 && et.wireType === 5) nextEllipse.y = er.readFloat();
        else if (et.fieldNumber === 3 && et.wireType === 5) nextEllipse.radiusX = er.readFloat();
        else if (et.fieldNumber === 4 && et.wireType === 5) nextEllipse.radiusY = er.readFloat();
        else er.skipField(et.wireType);
      }
      ellipse = nextEllipse;
    } else if (fieldNumber === 10 && wireType === 2) {
      styles = parseShapeStyle(r.readBytes());
    } else if (fieldNumber === 11 && wireType === 2) {
      transform = parseTransform(r.readBytes());
    } else {
      r.skipField(wireType);
    }
  }

  return { type, d, rect, ellipse, styles, transform };
}

function parseFrameEntity(bytes: Uint8Array): SvgaFrame {
  const r = new ProtoReader(bytes);
  const frame: SvgaFrame = {
    alpha: 0,
    layout: { x: 0, y: 0, width: 0, height: 0 },
    transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
  };
  const shapes: SvgaShape[] = [];
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 5) frame.alpha = r.readFloat();
    else if (fieldNumber === 2 && wireType === 2) frame.layout = parseLayout(r.readBytes());
    else if (fieldNumber === 3 && wireType === 2) frame.transform = parseTransform(r.readBytes());
    else if (fieldNumber === 4 && wireType === 2) frame.clipPath = r.readString();
    else if (fieldNumber === 5 && wireType === 2) shapes.push(parseShapeEntity(r.readBytes()));
    else r.skipField(wireType);
  }
  if (shapes.length > 0) {
    frame.shapes = shapes;
  }
  return frame;
}

function parseSpriteEntity(bytes: Uint8Array): SvgaSprite {
  const r = new ProtoReader(bytes);
  let imageKey = '';
  let matteKey: string | undefined;
  const frames: SvgaFrame[] = [];
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 2) imageKey = r.readString();
    else if (fieldNumber === 2 && wireType === 2) frames.push(parseFrameEntity(r.readBytes()));
    else if (fieldNumber === 3 && wireType === 2) matteKey = r.readString();
    else r.skipField(wireType);
  }
  return { imageKey, matteKey, frames };
}

function parseSvga1Zip(svgaBytes: Uint8Array): ParsedSvgaMovie {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(svgaBytes);
  } catch {
    throw new Error('ZIP container is corrupted and cannot be opened as SVGA 1.x.');
  }

  const specEntryKey = Object.keys(entries).find(
    (k) => k === 'movie.spec' || k.endsWith('/movie.spec')
  );
  if (!specEntryKey) {
    throw new Error('ZIP archive does not contain movie.spec (not an SVGA 1.x animation).');
  }

  let spec: {
    ver?: string;
    movie?: { viewBox?: { width?: number; height?: number }; fps?: number; frames?: number };
    images?: Record<string, string>;
    sprites?: Array<{
      imageKey?: string;
      matteKey?: string;
      frames?: Array<{
        alpha?: number;
        layout?: Partial<SvgaLayout>;
        transform?: Partial<SvgaTransform>;
        clipPath?: string;
      }>;
    }>;
  };
  try {
    spec = JSON.parse(strFromU8(entries[specEntryKey]));
  } catch {
    throw new Error('movie.spec inside SVGA 1.x ZIP is invalid JSON.');
  }

  const width = Math.round(Number(spec.movie?.viewBox?.width || 0));
  const height = Math.round(Number(spec.movie?.viewBox?.height || 0));
  const fps = Math.round(Number(spec.movie?.fps || 20));
  const frameCount = Math.round(Number(spec.movie?.frames || 0));
  if (width <= 0 || height <= 0 || frameCount <= 0) {
    throw new Error('SVGA 1.x movie.spec is missing valid dimensions or frame count.');
  }

  const images = new Map<string, Uint8Array>();
  const assetMetadata: SvgaAssetInfo[] = [];
  let uncompressedSize = entries[specEntryKey].byteLength;

  const specImages = spec.images || {};
  for (const [key, filenameVal] of Object.entries(specImages)) {
    const cleanTarget = String(filenameVal || key).replace(/^\/+/, '');
    const matchedEntry =
      entries[cleanTarget] ||
      entries[`${cleanTarget}.png`] ||
      entries[`${key}.png`] ||
      Object.entries(entries).find(([entryName]) => entryName.endsWith(`/${cleanTarget}`) || entryName.endsWith(`/${cleanTarget}.png`))?.[1];
    if (matchedEntry && matchedEntry.byteLength > 0) {
      const copy = new Uint8Array(matchedEntry);
      images.set(key, copy);
      uncompressedSize += copy.byteLength;
      const meta = detectAssetFormat(copy);
      assetMetadata.push({
        key,
        byteLength: copy.byteLength,
        format: meta.format,
        isAudio: meta.isAudio,
      });
    }
  }

  let clipPathCount = 0;
  let matteSpriteCount = 0;
  const sprites: SvgaSprite[] = (spec.sprites || []).map((sp) => {
    if (sp.matteKey) matteSpriteCount += 1;
    const frames: SvgaFrame[] = (sp.frames || []).map((f) => {
      if (f.clipPath) clipPathCount += 1;
      return {
        alpha: typeof f.alpha === 'number' ? f.alpha : 0,
        layout: {
          x: Number(f.layout?.x || 0),
          y: Number(f.layout?.y || 0),
          width: Number(f.layout?.width || 0),
          height: Number(f.layout?.height || 0),
        },
        transform: {
          a: typeof f.transform?.a === 'number' ? f.transform.a : 1,
          b: typeof f.transform?.b === 'number' ? f.transform.b : 0,
          c: typeof f.transform?.c === 'number' ? f.transform.c : 0,
          d: typeof f.transform?.d === 'number' ? f.transform.d : 1,
          tx: typeof f.transform?.tx === 'number' ? f.transform.tx : 0,
          ty: typeof f.transform?.ty === 'number' ? f.transform.ty : 0,
        },
        clipPath: f.clipPath,
      };
    });
    return {
      imageKey: sp.imageKey || '',
      matteKey: sp.matteKey,
      frames,
    };
  });

  return {
    version: spec.ver || '1.0',
    containerFormat: 'svga1-zip-spec',
    width,
    height,
    fps: fps > 0 ? fps : 20,
    frameCount,
    images,
    sprites,
    audios: [],
    audioKeys: [],
    assetMetadata,
    totalShapeCount: 0,
    clipPathCount,
    matteSpriteCount,
    compressedSize: svgaBytes.byteLength,
    uncompressedSize,
  };
}

export function parseSvgaBinary(svgaBytes: Uint8Array): ParsedSvgaMovie {
  if (!svgaBytes || svgaBytes.length < 16) {
    throw new Error('File is too small to be a valid SVGA animation.');
  }

  // SVGA 1.x starts with PK ZIP magic header (0x50 0x4B)
  if (svgaBytes[0] === 0x50 && svgaBytes[1] === 0x4b) {
    return parseSvga1Zip(svgaBytes);
  }

  let protoBytes: Uint8Array;
  try {
    protoBytes = unzlibSync(svgaBytes);
  } catch {
    throw new Error('Not a valid zlib-compressed SVGA 2.0 or ZIP SVGA 1.x archive.');
  }

  const reader = new ProtoReader(protoBytes);
  let version = '2.0';
  let width = 0;
  let height = 0;
  let fps = 20;
  let frameCount = 0;
  const images = new Map<string, Uint8Array>();
  const assetMetadata: SvgaAssetInfo[] = [];
  const sprites: SvgaSprite[] = [];
  const audios: SvgaAudio[] = [];
  const audioKeys: string[] = [];

  while (!reader.eof) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === 2) {
      version = reader.readString();
    } else if (fieldNumber === 2 && wireType === 2) {
      const pr = new ProtoReader(reader.readBytes());
      while (!pr.eof) {
        const pt = pr.readTag();
        if (pt.fieldNumber === 1 && pt.wireType === 5) width = Math.round(pr.readFloat());
        else if (pt.fieldNumber === 2 && pt.wireType === 5) height = Math.round(pr.readFloat());
        else if (pt.fieldNumber === 3 && pt.wireType === 0) fps = pr.readVarint();
        else if (pt.fieldNumber === 4 && pt.wireType === 0) frameCount = pr.readVarint();
        else pr.skipField(pt.wireType);
      }
    } else if (fieldNumber === 3 && wireType === 2) {
      const mr = new ProtoReader(reader.readBytes());
      let key = '';
      let val: Uint8Array = new Uint8Array(0);
      while (!mr.eof) {
        const mt = mr.readTag();
        if (mt.fieldNumber === 1 && mt.wireType === 2) key = mr.readString();
        else if (mt.fieldNumber === 2 && mt.wireType === 2) val = mr.readBytes();
        else mr.skipField(mt.wireType);
      }
      if (key && val.length > 0) {
        const copy = new Uint8Array(val);
        images.set(key, copy);
        const meta = detectAssetFormat(copy);
        assetMetadata.push({
          key,
          byteLength: copy.byteLength,
          format: meta.format,
          isAudio: meta.isAudio,
        });
      }
    } else if (fieldNumber === 4 && wireType === 2) {
      sprites.push(parseSpriteEntity(reader.readBytes()));
    } else if (fieldNumber === 5 && wireType === 2) {
      const ar = new ProtoReader(reader.readBytes());
      let audioKey = '';
      let startFrame = 0;
      let endFrame = 0;
      let startTime = 0;
      let totalTime = 0;
      while (!ar.eof) {
        const at = ar.readTag();
        if (at.fieldNumber === 1 && at.wireType === 2) audioKey = ar.readString();
        else if (at.fieldNumber === 2 && at.wireType === 0) startFrame = ar.readVarint();
        else if (at.fieldNumber === 3 && at.wireType === 0) endFrame = ar.readVarint();
        else if (at.fieldNumber === 4 && at.wireType === 0) startTime = ar.readVarint();
        else if (at.fieldNumber === 5 && at.wireType === 0) totalTime = ar.readVarint();
        else ar.skipField(at.wireType);
      }
      if (audioKey) {
        audioKeys.push(audioKey);
        audios.push({
          audioKey,
          startFrame,
          endFrame,
          startTime,
          totalTime,
        });
      }
    } else {
      reader.skipField(wireType);
    }
  }

  if (width <= 0 || height <= 0 || frameCount <= 0) {
    throw new Error('Decoded SVGA binary is missing valid MovieParams dimensions or frame count.');
  }

  let totalShapeCount = 0;
  let clipPathCount = 0;
  let matteSpriteCount = 0;
  for (const sprite of sprites) {
    if (sprite.matteKey) matteSpriteCount += 1;
    for (const f of sprite.frames) {
      if (f.clipPath) clipPathCount += 1;
      if (f.shapes) totalShapeCount += f.shapes.length;
    }
  }

  return {
    version: version || '2.0',
    containerFormat: 'svga2-zlib-protobuf',
    width,
    height,
    fps: fps > 0 ? fps : 20,
    frameCount,
    images,
    sprites,
    audios,
    audioKeys,
    assetMetadata,
    totalShapeCount,
    clipPathCount,
    matteSpriteCount,
    compressedSize: svgaBytes.byteLength,
    uncompressedSize: protoBytes.byteLength,
  };
}

export function detectBinaryContainerSignature(bytes: Uint8Array): string {
  if (!bytes || bytes.length < 4) return 'Empty or truncated binary';
  if (bytes[0] === 0x78 && (bytes[1] === 0x9c || bytes[1] === 0xda || bytes[1] === 0x01 || bytes[1] === 0x5e)) {
    return 'zlib stream (SVGA 2.0 header 0x78)';
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return 'ZIP archive (PK 0x504B)';
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'PNG image (not SVGA)';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'JPEG image (not SVGA)';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'WebP image (not SVGA)';
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'GIF animation (not SVGA)';
  }
  if (bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return 'MP4/MOV video (not SVGA)';
  }
  if (bytes[0] === 0x3c) {
    return 'HTML/XML/SVG text (not SVGA)';
  }
  const hex = Array.from(bytes.subarray(0, 4))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
  return `Unknown binary (${hex})`;
}

export function inspectSvgaFile(bytes: Uint8Array): SvgaCheckReport {
  const detectedSignature = detectBinaryContainerSignature(bytes);
  try {
    const movie = parseSvgaBinary(bytes);
    const warnings: string[] = [];

    if (movie.sprites.length === 0) {
      warnings.push('No sprite layers were found inside this SVGA file.');
    }
    const missingKeys = movie.sprites
      .filter((s) => s.imageKey && !s.imageKey.endsWith('.vector') && !movie.images.has(s.imageKey) && s.frames.every((f) => !f.shapes?.length))
      .map((s) => s.imageKey);
    if (missingKeys.length > 0) {
      warnings.push(
        `${missingKeys.length} sprite layer(s) reference external/missing keys (${missingKeys.slice(0, 3).join(', ')}).`
      );
    }
    const jpegFrames = movie.assetMetadata.filter((m) => m.format === 'JPEG').length;
    if (jpegFrames > 0) {
      warnings.push(
        `Contains ${jpegFrames} JPEG frame(s). Some strict gift apps and thumbnail generators prefer PNG frames.`
      );
    }
    const missingAudioKeys = movie.audioKeys.filter((k) => !movie.images.has(k));
    if (missingAudioKeys.length > 0) {
      warnings.push(
        `${missingAudioKeys.length} audio track(s) reference missing MP3 bytes (${missingAudioKeys.slice(0, 3).join(', ')}).`
      );
    }
    if (movie.matteSpriteCount > 0) {
      warnings.push(`Uses ${movie.matteSpriteCount} matte mask layer(s).`);
    }

    return {
      valid: true,
      detectedSignature,
      movie,
      warnings,
    };
  } catch (err) {
    return {
      valid: false,
      detectedSignature,
      error: err instanceof Error ? err.message : 'Unable to decode SVGA binary.',
      warnings: [],
    };
  }
}

export interface SvgaIntegrityResult {
  valid: boolean;
  errors: string[];
  movie?: ParsedSvgaMovie;
}

/**
 * Strictly validates an SVGA 2.0 zlib-protobuf binary before delivering it to users.
 * Verifies zlib header & checksum, MovieParams, sprite image keys, exact frame count,
 * explicit non-null layout + transform with finite floats on every frame, real image
 * magic bytes, and valid MP3/ID3 bytes for every registered audio track.
 */
export function verifySvgaIntegrity(bytes: Uint8Array): SvgaIntegrityResult {
  const errors: string[] = [];
  if (!bytes || bytes.length < 16) {
    return { valid: false, errors: ['SVGA binary is empty or truncated.'] };
  }

  if (bytes[0] !== 0x78 || ((bytes[0] * 256 + bytes[1]) % 31) !== 0) {
    errors.push('Invalid zlib header (expected standard 0x78 SVGA 2.0 header).');
    return { valid: false, errors };
  }

  let protoBytes: Uint8Array;
  try {
    protoBytes = unzlibSync(bytes);
  } catch {
    return { valid: false, errors: ['Failed to inflate zlib stream.'] };
  }

  try {
    const reader = new ProtoReader(protoBytes);
    let version = '';
    let hasParams = false;
    let width = 0;
    let height = 0;
    let fps = 0;
    let frameCount = 0;
    const rawImages = new Map<string, Uint8Array>();
    const rawSprites: Array<{
      imageKey: string;
      frames: Array<{
        hasLayout: boolean;
        hasTransform: boolean;
        hasShape: boolean;
        floatsValid: boolean;
      }>;
    }> = [];
    const rawAudios: Array<{
      audioKey: string;
      startFrame: number;
      endFrame: number;
      totalTime: number;
    }> = [];

    while (!reader.eof) {
      const { fieldNumber, wireType } = reader.readTag();
      if (fieldNumber === 1 && wireType === 2) {
        version = reader.readString();
      } else if (fieldNumber === 2 && wireType === 2) {
        hasParams = true;
        const pr = new ProtoReader(reader.readBytes());
        while (!pr.eof) {
          const pt = pr.readTag();
          if (pt.fieldNumber === 1 && pt.wireType === 5) width = pr.readFloat();
          else if (pt.fieldNumber === 2 && pt.wireType === 5) height = pr.readFloat();
          else if (pt.fieldNumber === 3 && pt.wireType === 0) fps = pr.readVarint();
          else if (pt.fieldNumber === 4 && pt.wireType === 0) frameCount = pr.readVarint();
          else pr.skipField(pt.wireType);
        }
      } else if (fieldNumber === 3 && wireType === 2) {
        const mr = new ProtoReader(reader.readBytes());
        let key = '';
        let val: Uint8Array = new Uint8Array(0);
        while (!mr.eof) {
          const mt = mr.readTag();
          if (mt.fieldNumber === 1 && mt.wireType === 2) key = mr.readString();
          else if (mt.fieldNumber === 2 && mt.wireType === 2) val = mr.readBytes();
          else mr.skipField(mt.wireType);
        }
        if (!key) errors.push('Image map contains an empty key.');
        else if (val.length === 0) errors.push(`Image entry "${key}" is empty.`);
        else rawImages.set(key, val);
      } else if (fieldNumber === 4 && wireType === 2) {
        const sr = new ProtoReader(reader.readBytes());
        let imageKey = '';
        const spriteFrames: Array<{
          hasLayout: boolean;
          hasTransform: boolean;
          hasShape: boolean;
          floatsValid: boolean;
        }> = [];
        while (!sr.eof) {
          const st = sr.readTag();
          if (st.fieldNumber === 1 && st.wireType === 2) imageKey = sr.readString();
          else if (st.fieldNumber === 2 && st.wireType === 2) {
            const fr = new ProtoReader(sr.readBytes());
            let hasLayout = false;
            let hasTransform = false;
            let hasShape = false;
            let floatsValid = true;
            while (!fr.eof) {
              const ft = fr.readTag();
              if (ft.fieldNumber === 1 && ft.wireType === 5) {
                const alpha = fr.readFloat();
                if (!Number.isFinite(alpha)) floatsValid = false;
              } else if (ft.fieldNumber === 2 && ft.wireType === 2) {
                hasLayout = true;
                const lr = new ProtoReader(fr.readBytes());
                while (!lr.eof) {
                  const lt = lr.readTag();
                  if (lt.fieldNumber >= 1 && lt.fieldNumber <= 4 && lt.wireType === 5) {
                    if (!Number.isFinite(lr.readFloat())) floatsValid = false;
                  } else lr.skipField(lt.wireType);
                }
              } else if (ft.fieldNumber === 3 && ft.wireType === 2) {
                hasTransform = true;
                const tr = new ProtoReader(fr.readBytes());
                while (!tr.eof) {
                  const tt = tr.readTag();
                  if (tt.fieldNumber >= 1 && tt.fieldNumber <= 6 && tt.wireType === 5) {
                    if (!Number.isFinite(tr.readFloat())) floatsValid = false;
                  } else tr.skipField(tt.wireType);
                }
              } else if (ft.fieldNumber === 5 && ft.wireType === 2) {
                hasShape = true;
                fr.skipField(ft.wireType);
              } else fr.skipField(ft.wireType);
            }
            spriteFrames.push({ hasLayout, hasTransform, hasShape, floatsValid });
          } else sr.skipField(st.wireType);
        }
        rawSprites.push({ imageKey, frames: spriteFrames });
      } else if (fieldNumber === 5 && wireType === 2) {
        const ar = new ProtoReader(reader.readBytes());
        let audioKey = '';
        let startFrame = 0;
        let endFrame = 0;
        let totalTime = 0;
        while (!ar.eof) {
          const at = ar.readTag();
          if (at.fieldNumber === 1 && at.wireType === 2) audioKey = ar.readString();
          else if (at.fieldNumber === 2 && at.wireType === 0) startFrame = ar.readVarint();
          else if (at.fieldNumber === 3 && at.wireType === 0) endFrame = ar.readVarint();
          else if (at.fieldNumber === 5 && at.wireType === 0) totalTime = ar.readVarint();
          else ar.skipField(at.wireType);
        }
        rawAudios.push({ audioKey, startFrame, endFrame, totalTime });
      } else {
        reader.skipField(wireType);
      }
    }

    if (version !== '2.0') {
      errors.push(`Unexpected SVGA version "${version || 'missing'}" (expected "2.0").`);
    }
    if (!hasParams || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      errors.push('MovieParams is missing valid positive width/height.');
    }
    if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(frameCount) || frameCount <= 0) {
      errors.push('MovieParams is missing valid positive fps/frameCount.');
    }
    if (rawSprites.length === 0) {
      errors.push('SVGA contains zero sprite layers.');
    }

    const audioKeySet = new Set(rawAudios.map((a) => a.audioKey));

    for (let s = 0; s < rawSprites.length; s += 1) {
      const sp = rawSprites[s];
      const isVector = sp.imageKey.endsWith('.vector') || sp.frames.some((f) => f.hasShape);
      if (!sp.imageKey) {
        errors.push(`Sprite #${s} has an empty imageKey.`);
      } else if (!isVector && !rawImages.has(sp.imageKey)) {
        errors.push(`Sprite "${sp.imageKey}" is missing from images map.`);
      }
      if (frameCount > 0 && sp.frames.length !== frameCount) {
        errors.push(`Sprite "${sp.imageKey}" has ${sp.frames.length} frames, expected ${frameCount}.`);
      }
      for (let f = 0; f < sp.frames.length; f += 1) {
        const fr = sp.frames[f];
        if (!fr.hasLayout) {
          errors.push(`Sprite "${sp.imageKey}" frame ${f} is missing explicit layout.`);
          break;
        }
        if (!fr.hasTransform) {
          errors.push(`Sprite "${sp.imageKey}" frame ${f} is missing explicit transform.`);
          break;
        }
        if (!fr.floatsValid) {
          errors.push(`Sprite "${sp.imageKey}" frame ${f} contains non-finite float value.`);
          break;
        }
      }
    }

    for (const [key, val] of rawImages.entries()) {
      const meta = detectAssetFormat(val);
      if (audioKeySet.has(key)) {
        if (!meta.isAudio) {
          errors.push(`Audio entry "${key}" does not have valid MP3/ID3 header bytes.`);
        }
      } else if (meta.isAudio || meta.format === 'Unknown') {
        errors.push(`Image entry "${key}" does not have valid PNG/JPEG/WebP/GIF magic bytes.`);
      }
    }

    for (const audio of rawAudios) {
      if (!audio.audioKey || !rawImages.has(audio.audioKey)) {
        errors.push(`Audio track "${audio.audioKey}" is missing MP3 payload in images map.`);
      }
      if (audio.endFrame <= audio.startFrame) {
        errors.push(`Audio track "${audio.audioKey}" has invalid frame range (${audio.startFrame}-${audio.endFrame}).`);
      }
      if (audio.totalTime <= 0) {
        errors.push(`Audio track "${audio.audioKey}" has invalid totalTime (${audio.totalTime}).`);
      }
    }

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    const movie = parseSvgaBinary(bytes);
    return { valid: true, errors: [], movie };
  } catch (err) {
    return {
      valid: false,
      errors: [err instanceof Error ? err.message : 'Protobuf decode error during SVGA verification.'],
    };
  }
}

export function isValidSvgaBytes(bytes: Uint8Array): boolean {
  try {
    const parsed = parseSvgaBinary(bytes);
    return parsed.frameCount > 0 && parsed.width > 0 && parsed.height > 0;
  } catch {
    return false;
  }
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}
