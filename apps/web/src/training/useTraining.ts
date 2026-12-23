import type { ServerMessage } from "@knurl/protocol";
import type { DetectorEvent } from "@knurl/protocol/detector";
import type { GameState } from "@knurl/rules";
import { useEffect, useState } from "react";
import { reportError } from "../errors";
import type { Look, Place } from "./chooser";
import { maySave } from "./phone";
import type { TrainingSession } from "./trainingSession";

/**
 * The training pictures of this phone, for the camera page. On a phone that doesn't save any, which is almost every
 * phone, this does nothing, and the code that makes them isn't even loaded.
 */
export class Training {
  private session: TrainingSession | null = null;
  private scoring = { dartsWait: false, playing: false };
  private open = false;

  constructor(
    private readonly room: string,
    private readonly load: () => Promise<{ trainingSession: (room: string) => TrainingSession }> = () =>
      import("./trainingSession"),
  ) {}

  async start(): Promise<void> {
    this.open = true;
    if (!this.session) {
      const { trainingSession } = await this.load();
      this.session ??= trainingSession(this.room);
    }
    if (!this.open) return;
    this.session.outbox.scoring(this.scoring);
    this.session.outbox.start();
  }

  stop(): void {
    this.open = false;
    this.session?.outbox.stop();
    this.release();
  }

  look(look: Look, frame: CanvasImageSource | null, place: () => Place | null): void {
    this.session?.camera.look(look, frame, place);
  }

  event(e: DetectorEvent): void {
    this.session?.camera.event(e);
  }

  received(m: ServerMessage): void {
    this.session?.camera.received(m);
  }

  /** The camera stopped: keep no picture. */
  release(): void {
    this.session?.camera.release();
  }

  online(): void {
    this.session?.outbox.tryAgain();
  }

  /** Scoring goes first: see Outbox. */
  scores(now: { dartsWait: boolean; playing: boolean }): void {
    this.scoring = now;
    this.session?.outbox.scoring(now);
  }
}

export function useTraining(room: string): Training | null {
  const [training] = useState(() => (maySave() ? new Training(room.toUpperCase()) : null));
  useEffect(() => {
    if (!training) return;
    training.start().catch(reportError);
    const online = () => training.online();
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("online", online);
      training.stop();
    };
  }, [training]);
  return training;
}

export function useScoringFirst(training: Training | null, dartsWait: boolean, game: GameState | null): void {
  const playing = game !== null && !game.finished;
  useEffect(() => training?.scores({ dartsWait, playing }), [training, dartsWait, playing]);
}
