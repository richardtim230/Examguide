import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';

const MAX_TEXT_CHARS = Number(process.env.INTELLICLASS_MAX_TEXT_CHARS || 500000);
function makeChunks(text, size = 4500) {
  const chunks = []; let offset = 0;
  while (offset < text.length) {
    let end = Math.min(offset + size, text.length);
    if (end < text.length) { const boundary = text.lastIndexOf('\n', end); if (boundary > offset + size * 0.55) end = boundary; }
    const part = text.slice(offset, end).trim();
    if (part) chunks.push({ page: chunks.length + 1, text: part });
    offset = end;
  }
  return chunks;
}
export async function extractDocument(file) {
  const name = (file.originalname || '').toLowerCase(); let text = '';
  if (name.endsWith('.pdf') || file.mimetype === 'application/pdf') {
    const parsed = await pdfParse(file.buffer); text = parsed.text || '';
  } else if (name.endsWith('.docx') || file.mimetype.includes('wordprocessingml')) {
    const parsed = await mammoth.extractRawText({ buffer: file.buffer }); text = parsed.value || '';
  } else if (name.endsWith('.txt') || name.endsWith('.md') || file.mimetype.startsWith('text/')) {
    text = file.buffer.toString('utf8');
  } else {
    throw Object.assign(new Error('Unsupported file. Upload PDF, DOCX, TXT or MD.'), { status: 415 });
  }
  text = text.replace(/\u0000/g, '').trim();
  if (!text) throw Object.assign(new Error('No readable text was extracted. Scanned PDFs need OCR before they can be discussed.'), { status: 422 });
  if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS);
  return { text, chunks: makeChunks(text) };
}
