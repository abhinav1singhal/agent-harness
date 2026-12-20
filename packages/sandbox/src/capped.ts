/** Collects output but keeps only the first and last parts once it grows past a limit. */
export class CappedOutput {
  private head = "";
  private tail = "";
  private total = 0;
  private readonly half: number;

  constructor(private readonly limit: number) {
    this.half = Math.floor(limit / 2);
  }

  push(chunk: string): void {
    this.total += chunk.length;
    if (this.head.length < this.half) {
      const room = this.half - this.head.length;
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    if (chunk) this.tail = (this.tail + chunk).slice(-this.half);
  }

  get truncated(): boolean {
    return this.total > this.limit;
  }

  toString(): string {
    if (!this.truncated) return this.head + this.tail;
    const omitted = this.total - this.head.length - this.tail.length;
    return `${this.head}\n... [${omitted} characters omitted] ...\n${this.tail}`;
  }
}
