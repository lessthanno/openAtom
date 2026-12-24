export const deletionKey = "openAtom:project-deleted";
export const deletedProjects = new Set<string>();

export function announceProjectDeletion(sid: string) {
  deletedProjects.add(sid);
  try {
    // Other tabs receive a storage event. Do not persist a list of projects.
    localStorage.setItem(deletionKey, sid);
    localStorage.removeItem(deletionKey);
  } catch {
    // Focus, visibility and back-forward cache restoration also check access.
  }
}
