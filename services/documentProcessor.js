import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import AdmZip from 'adm-zip';

const MAX_TEXT_CHARS = Number(process.env.INTELLICLASS_MAX_TEXT_CHARS || 500000);
const MAX_VISUAL_BYTES = Number(process.env.INTELLICLASS_MAX_VISUAL_BYTES || 8 * 1024 * 1024);
const MAX_PPTX_IMAGES = Number(process.env.INTELLICLASS_MAX_PPTX_IMAGES || 8);

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

const IMAGE_MIME_ALIASES = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/webp': 'image/webp'
};

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function makeChunks(text, size = 4500) {
  const chunks = [];
  let offset = 0;

  while (offset < text.length) {
    let end = Math.min(offset + size, text.length);

    if (end < text.length) {
      const boundary = text.lastIndexOf('\n', end);
      if (boundary > offset + size * 0.55) end = boundary;
    }

    const part = text.slice(offset, end).trim();
    if (part) chunks.push({ page: chunks.length + 1, text: part });
    offset = end;
  }

  return chunks;
}

function xmlText(xml) {
  return [...String(xml).matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
    .map(match => match[1]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'"))
    .join(' ');
}

function extractPptx(file) {
  let zip;

  try {
    zip = new AdmZip(file.buffer);
  } catch {
    throw Object.assign(
      new Error('This PowerPoint file could not be opened. Please re-save it as a .pptx file and try again.'),
      { status: 422 }
    );
  }

  const entries = zip.getEntries();
  const slides = entries
    .filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.entryName))
    .sort((a, b) => {
      const aNumber = Number(a.entryName.match(/slide(\d+)/i)?.[1] || 0);
      const bNumber = Number(b.entryName.match(/slide(\d+)/i)?.[1] || 0);
      return aNumber - bNumber;
    });

  if (!slides.length) {
    throw Object.assign(
      new Error('No readable slides were found in this PowerPoint file. Please upload a valid .pptx presentation.'),
      { status: 422 }
    );
  }

  const text = slides
    .map((entry, index) => {
      const slideText = xmlText(entry.getData().toString('utf8'));
      return `SLIDE ${index + 1}\n${slideText || '[No selectable text on this slide. Inspect its visual content.]'}`;
    })
    .join('\n\n');

  const visuals = [];
  let totalBytes = 0;

  for (const entry of entries.filter(item => /^ppt\/media\//i.test(item.entryName))) {
    const extension = `.${entry.entryName.split('.').pop().toLowerCase()}`;
    const mimeType = IMAGE_MIME[extension];

    if (!mimeType || visuals.length >= MAX_PPTX_IMAGES) continue;

    const buffer = entry.getData();
    if (buffer.length > 2 * 1024 * 1024 || totalBytes + buffer.length > MAX_VISUAL_BYTES) continue;

    visuals.push({
      mimeType,
      data: buffer.toString('base64'),
      label: entry.entryName.split('/').pop()
    });

    totalBytes += buffer.length;
  }

  return { text, visuals, slideCount: slides.length };
}

function getImageMimeType(filename, suppliedMime) {
  const extension = filename.match(/\.(png|jpe?g|webp)$/i)?.[0]?.toLowerCase();
  const normalizedSuppliedMime = IMAGE_MIME_ALIASES[suppliedMime];

  // Prefer a recognized MIME type. If the browser sends a generic or missing
  // MIME type, fall back to the supported file extension.
  return normalizedSuppliedMime || IMAGE_MIME[extension] || null;
}

export async function extractDocument(file) {
  const name = String(file.originalname || '').toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase();
  let text = '';
  let visuals = [];
  let kind = 'document';
  let details = {};

  if (name.endsWith('.pdf') || mime === 'application/pdf') {
    const parsed = await pdfParse(file.buffer);
    text = parsed.text || '';
    kind = 'pdf';

    if (file.size <= MAX_VISUAL_BYTES) {
      visuals.push({
        mimeType: 'application/pdf',
        data: file.buffer.toString('base64'),
        label: file.originalname
      });
    }
  } else if (name.endsWith('.docx') || mime.includes('wordprocessingml')) {
    const parsed = await mammoth.extractRawText({ buffer: file.buffer });
    text = parsed.value || '';
  } else if (name.endsWith('.pptx') || mime === PPTX_MIME) {
    // A .pptx filename is sufficient when the browser supplies a generic MIME
    // type such as application/octet-stream.
    const result = extractPptx(file);
    text = result.text;
    visuals = result.visuals;
    kind = 'presentation';
    details.slideCount = result.slideCount;
  } else if (name.endsWith('.txt') || name.endsWith('.md') || mime.startsWith('text/')) {
    text = file.buffer.toString('utf8');
  } else if (mime.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(name)) {
    const imageMimeType = getImageMimeType(name, mime);

    if (!imageMimeType) {
      throw Object.assign(
        new Error('Use a PNG, JPG, JPEG or WEBP image.'),
        { status: 415 }
      );
    }

    if (file.size > MAX_VISUAL_BYTES) {
      throw Object.assign(
        new Error('This image is too large for visual analysis. Please upload an image under 8 MB.'),
        { status: 413 }
      );
    }

    visuals.push({
      mimeType: imageMimeType,
      data: file.buffer.toString('base64'),
      label: file.originalname
    });

    kind = 'image';
    text = `The student uploaded an image named "${file.originalname}". Inspect it carefully. Read visible labels, headings, diagrams, equations, tables and captions. Do not guess at unclear details.`;
  } else {
    throw Object.assign(
      new Error('Unsupported file. Upload PDF, DOCX, PPTX, TXT, Markdown, PNG, JPG, JPEG or WEBP.'),
      { status: 415 }
    );
  }

  text = text.replace(/\u0000/g, '').trim();

  if (!text && !visuals.length) {
    throw Object.assign(
      new Error('No readable content was found in this file.'),
      { status: 422 }
    );
  }

  if (text.length > MAX_TEXT_CHARS) {
    text = text.slice(0, MAX_TEXT_CHARS);
  }

  return {
    text,
    chunks: makeChunks(text),
    visuals,
    kind,
    ...details
  };
}
