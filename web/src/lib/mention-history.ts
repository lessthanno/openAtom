// Text and UTF-16 offsets only. Each editor has its own bounded history.
export type Draft = { value: string; start: number; end: number };
type Edit = { before: Draft; after: Draft; group: string; time: number };

export class MentionHistory {
  private past: Edit[] = [];
  private future: Edit[] = [];
  clear() {
    this.past = [];
    this.future = [];
  }
  record(before: Draft, after: Draft, group = "", time = Date.now()) {
    if (before.value === after.value) return;
    const last = this.past.at(-1);
    if (
      last &&
      group &&
      !this.future.length &&
      last.group === group &&
      time - last.time < 1000 &&
      before.value === last.after.value &&
      before.start === before.end &&
      last.after.end === before.start
    ) {
      last.after = after;
      last.time = time;
    } else {
      this.past.push({ before, after, group: before.start === before.end ? group : "", time });
      if (this.past.length > 100) this.past.shift();
    }
    this.future = [];
  }
  undo() {
    const edit = this.past.pop();
    if (edit) this.future.push(edit);
    return edit?.before;
  }
  redo() {
    const edit = this.future.pop();
    if (edit) this.past.push({ ...edit, group: "" });
    return edit?.after;
  }
}
