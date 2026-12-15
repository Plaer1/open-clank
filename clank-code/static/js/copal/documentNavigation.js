import { isOfficialDocument } from './graphModel.js';
import { extractReferenceSection } from './markdownResources.js';

export const WIKI_LESSON_ID = 'openclank-docs-wiki-recipes';

export function officialArticleId(doc) {
  return doc?.readOnly === true && isOfficialDocument(doc) && typeof doc.officialRef === 'string'
    ? doc.officialRef : '';
}

export async function openHandbookArticle({ presentation, articleId, getDocuments, refresh, isCurrent, openDocument }) {
  // Refresh the installed body through the index path that preserves drafts.
  await refresh();
  if (!isCurrent()) return null;
  const docs = getDocuments();
  const match = docs.find(doc => officialArticleId(doc) === articleId)
    || docs.find(doc => doc.readOnly === true && doc.builtin === true && doc.properties?.docId === articleId);
  if (!match) return null;
  openDocument(match.id, presentation === 'wiki' ? 'wiki' : 'notes', true, { mode:'reading', manualEntry:true });
  return match.id;
}

export async function resolveJournalConnection({ row, direction, valid, read, refreshDocument, hashText, isRevisionCurrent }) {
  const receipt = await read({ direction, witness:row.id });
  if (!valid()) return;
  const link=receipt.link, incoming=direction==='incoming';
  const endpoint=incoming?link.source:link.target;
  const doc=await refreshDocument(endpoint.id);
  const matches = () => doc.head === endpoint.head && isRevisionCurrent(doc);
  if (!valid()) return;
  if (!matches()) throw new Error('The page changed. Reload connections.');
  let line=1;
  const range=incoming?link.range:null;
  const blockId=incoming?link.sourceBlockId:link.targetBlockId;
  if (range) {
    const hash=await hashText(doc.text.slice(range.from,range.to));
    if (hash!==range.spellingHash) throw new Error('The source range changed. Reload connections.');
    line=range.line;
  } else if (blockId) {
    const blocks=doc.blocks || [], index=blocks.findIndex(item=>item.id===blockId);
    if (index<0) throw new Error('The linked block location is unavailable.');
    line=1+blocks.slice(0,index).reduce((lines,item)=>lines+String(item.source ?? item.text ?? '').split('\n').length,0);
  } else if (!incoming && link.fragment) {
    const section=extractReferenceSection(doc.text,link.fragment);
    if(section.status!=='resolved') throw new Error(section.status==='ambiguous'?'The section is ambiguous.':'The linked section is missing.');
    line=section.line;
  }
  if (!valid() || !matches()) return;
  return { doc, range, line, fragment:link.fragment, matches };
}
