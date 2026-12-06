// Reads a distributor's PDF stock report into text lines with positions,
// then hands them to parseDistPdfLines (in excel.js, shared with tests).
import { parseDistPdfLines } from './excel.js';

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
let loading = null;
function loadPdfjs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!loading) loading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${PDFJS}/pdf.min.js`;
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.js`; resolve(window.pdfjsLib); };
    s.onerror = () => { loading = null; reject(new Error('Could not load the PDF reader. Check the internet connection and try again.')); };
    document.head.appendChild(s);
  });
  return loading;
}

export async function readDistPdf(file, onStatus) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 }).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    onStatus?.(`Reading page ${p} of ${doc.numPages}…`);
    const tc = await (await doc.getPage(p)).getTextContent();
    const byY = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = it.transform[5];
      let row = byY.find((r) => Math.abs(r.y - y) <= 3);
      if (!row) { row = { y, items: [] }; byY.push(row); }
      row.items.push({ s: it.str, x: it.transform[4], w: it.width });
    }
    byY.sort((a, b) => b.y - a.y).forEach((r) => lines.push(r.items));
  }
  return parseDistPdfLines(lines);
}
