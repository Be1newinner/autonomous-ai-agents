// Jira Cloud stores rich text (descriptions, comments) as Atlassian Document
// Format (ADF). Agents work with plain text, so we convert both ways.

type Node = { type: string; text?: string; content?: Node[]; attrs?: Record<string, unknown> };

/** Lossy ADF -> plain text, keeping paragraphs, lists, headings and code blocks readable. */
export function adfToText(doc: unknown): string {
  if (doc == null) return '';
  if (typeof doc === 'string') return doc;
  const out: string[] = [];

  const inline = (n: Node): string => {
    if (n.type === 'text') return n.text ?? '';
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return String(n.attrs?.text ?? '@someone');
    if (n.type === 'emoji') return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
    if (n.type === 'inlineCard') return String(n.attrs?.url ?? '');
    return (n.content ?? []).map(inline).join('');
  };

  // Top-level blocks are separated by a blank line; nested ones aren't.
  const gap = (indent: string) => {
    if (indent === '') out.push('');
  };

  const block = (n: Node, indent = ''): void => {
    switch (n.type) {
      case 'doc':
        (n.content ?? []).forEach((c) => block(c, indent));
        break;
      case 'paragraph':
        out.push(indent + inline(n));
        gap(indent);
        break;
      case 'heading':
        out.push(`${indent}${'#'.repeat(Number(n.attrs?.level ?? 1))} ${inline(n)}`);
        gap(indent);
        break;
      case 'bulletList':
      case 'orderedList':
        (n.content ?? []).forEach((item, i) => {
          const marker = n.type === 'orderedList' ? `${i + 1}.` : '-';
          const parts = item.content ?? [];
          parts.forEach((p, j) => {
            if (j === 0 && p.type === 'paragraph') out.push(`${indent}${marker} ${inline(p)}`);
            else block(p, indent + '  ');
          });
        });
        gap(indent);
        break;
      case 'codeBlock':
        out.push(`${indent}\`\`\`${String(n.attrs?.language ?? '')}`, inline(n), `${indent}\`\`\``);
        gap(indent);
        break;
      case 'blockquote':
        (n.content ?? []).forEach((c) => block(c, indent + '> '));
        break;
      case 'rule':
        out.push(indent + '---');
        break;
      case 'table':
        for (const row of n.content ?? []) out.push(indent + '| ' + (row.content ?? []).map((c) => inline(c).trim()).join(' | ') + ' |');
        break;
      default:
        if (n.content) n.content.forEach((c) => block(c, indent));
        else if (n.text) out.push(indent + n.text);
    }
  };

  block(doc as Node);
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Plain text -> minimal ADF: one paragraph per blank-line-separated block. */
export function textToAdf(text: string) {
  const paragraphs = text.trim().split(/\n{2,}/);
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => {
      const lines = p.split('\n');
      const content: Node[] = [];
      lines.forEach((l, i) => {
        if (i > 0) content.push({ type: 'hardBreak' });
        if (l) content.push({ type: 'text', text: l });
      });
      return { type: 'paragraph', content };
    }),
  };
}
