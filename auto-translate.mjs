// Persist discovered uploads independently of the front-page catalog.
export function discoverUploads(state, previous, feeds) {
  const known = new Set(state?.known || previous.map((video) => video.id));
  const pending = [...(state?.pending || [])];
  // An empty installation establishes a baseline without translating old uploads.
  const hasBaseline = Boolean(state) || previous.length > 0;
  for (const video of feeds) {
    if (!known.has(video.id) && hasBaseline) pending.push({ id: video.id, attempts: 0 });
    known.add(video.id);
  }
  return { known: [...known], pending };
}
