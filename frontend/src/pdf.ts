// A small PDF writer for plain text in a fixed-width font: enough for a payslip.
const LINES = 56;

const escape = (line: string) => line.replace(/[^\x20-\x7e]/g, "?").replace(/[\\()]/g, "\\$&");

export function pdf(lines: string[]): string {
  const pages: string[][] = [];
  for (let i = 0; i === 0 || i < lines.length; i += LINES) pages.push(lines.slice(i, i + LINES));

  // 1 catalog, 2 page list, 3 font, then a page and its content for each page.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
  ];
  pages.forEach((page, i) => {
    const content = `BT /F1 9 Tf 13 TL 48 800 Td ${page.map((l) => `(${escape(l)}) Tj T*`).join(" ")} ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  });

  // Everything is ASCII, so string lengths are byte offsets.
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
