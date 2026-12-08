// SerialDraft runs every operation that touches the composer's draft one at a time, each seeing
// the id the previous one produced. saveDraft destroys the old draft and creates a new one, so two
// concurrent calls with the same old id could both succeed and leave an orphan in Drafts.
export class SerialDraft {
  private tail: Promise<void> = Promise.resolve();
  private current: string | undefined;

  constructor(initialId?: string) { this.current = initialId; }

  get id(): string | undefined { return this.current; }

  // enqueue waits for everything queued before it (whether that succeeded or not), runs task with
  // the current draft id, then records nextId(result) as the id for whoever comes next. When the
  // task throws, the id is left unchanged.
  enqueue<R>(task: (id: string | undefined) => Promise<R>, nextId: (result: R) => string | undefined): Promise<R> {
    const run = this.tail.then(async () => {
      const result = await task(this.current);
      this.current = nextId(result);
      return result;
    });
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  // idle resolves once everything queued so far has settled.
  idle(): Promise<void> { return this.tail; }
}
