/** A Markdown or text file as a formatted page to read or print. The file's own address is always a download. */
export const readPageUrl = (userId: string, path: string) =>
  `/agents/hub/${encodeURIComponent(userId)}/download?${new URLSearchParams({ kind: "file", ref: path, format: "html", inline: "1" })}`;
