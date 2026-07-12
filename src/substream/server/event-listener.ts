import { substreamLogger as logger } from "@/utils/logger.js";

export type EventCallback<T = unknown> = (
  event: T,
  signature: string,
  slot: number,
) => Promise<void>;

interface AnchorEventProgramAdapter {
  addEventListener(
    eventName: string,
    callback: (event: unknown, slot: number, signature: string) => void,
  ): number;
  removeEventListener(listenerId: number): Promise<void>;
}

export class EventListener {
  private readonly program: AnchorEventProgramAdapter;
  private handlers: Map<string, EventCallback<unknown>[]> = new Map();
  private anchorListeners: Map<number, string> = new Map();
  private nextListenerId = 1;

  constructor(program: unknown) {
    this.program = toAnchorEventProgram(program);
  }

  registerHandler<T = unknown>(
    eventName: string,
    handler: EventCallback<T>,
  ): number {
    const listenerId = this.nextListenerId++;
    if (!this.handlers.has(eventName)) {
      this.handlers.set(eventName, []);
    }
    this.handlers.get(eventName)!.push(handler as EventCallback<unknown>);
    if (!this.hasAnchorListener(eventName)) {
      this.createAnchorListener(eventName);
    }
    return listenerId;
  }

  unregisterHandler(_listenerId: number): void {}

  unregisterEvent(eventName: string): void {
    this.handlers.delete(eventName);
    for (const [anchorId, name] of this.anchorListeners.entries()) {
      if (name === eventName) {
        this.program.removeEventListener(anchorId);
        this.anchorListeners.delete(anchorId);
        break;
      }
    }
  }

  removeAllListeners(): void {
    for (const anchorId of this.anchorListeners.keys()) {
      this.program.removeEventListener(anchorId);
    }
    this.anchorListeners.clear();
    this.handlers.clear();
  }

  getListenerCount(): number {
    return this.anchorListeners.size;
  }

  getRegisteredEvents(): string[] {
    return Array.from(this.handlers.keys());
  }

  private hasAnchorListener(eventName: string): boolean {
    for (const [, name] of this.anchorListeners.entries()) {
      if (name === eventName) {
        return true;
      }
    }
    return false;
  }

  private createAnchorListener(eventName: string): void {
    const anchorListenerId = this.program.addEventListener(
      eventName,
      async (event: unknown, slot: number, signature: string) => {
        logger.info({ eventName, slot, signature }, "event received");
        try {
          const handlers = this.handlers.get(eventName);
          if (handlers && handlers.length > 0) {
            await Promise.all(
              handlers.map((handler) => handler(event, signature, slot)),
            );
          }
        } catch (error) {
          logger.error(
            { err: error, eventName, slot, signature },
            "event handler failed",
          );
        }
      },
    );

    this.anchorListeners.set(anchorListenerId, eventName);
  }
}

function toAnchorEventProgram(value: unknown): AnchorEventProgramAdapter {
  if (!value || typeof value !== "object") {
    throw new TypeError("Invalid Anchor event program");
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.addEventListener !== "function" ||
    typeof candidate.removeEventListener !== "function"
  ) {
    throw new TypeError("Anchor event program does not support listeners");
  }
  return value as AnchorEventProgramAdapter;
}
