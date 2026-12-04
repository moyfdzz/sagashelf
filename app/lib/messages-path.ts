/**
 * The address of a page of the messages panel (SAG-201), with what the page says after it. The
 * first page carries no `page`, so the addresses of before still name it.
 */
export function messagesPath(page: number, query = ""): string {
  const parts = [page > 1 ? `page=${page}` : "", query].filter(Boolean);
  return parts.length > 0
    ? `/admin/messages?${parts.join("&")}`
    : "/admin/messages";
}
