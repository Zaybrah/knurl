import { z } from "zod";
import { CallSchema, SdpSchema } from "./video";

/**
 * A screen on a computer can look at the camera pictures of a phone and say where it sees darts. The pictures go straight
 * from the one to the other. Only these messages pass through the server, and the phone goes on sending the darts.
 */

/** Made by the server. A tab keeps its own, and with that it is the same computer again after a reload. */
export const CountKeySchema = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/);
/** Follows from the key, and doesn't give it away. A phone says yes to this, because another computer can get the number. */
export const CountNameSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** What people compare on both screens. */
export const COUNT_NUMBERS = { from: 10, to: 99 } as const;
export const CountNumberSchema = z.number().int().min(COUNT_NUMBERS.from).max(COUNT_NUMBERS.to);

/**
 * From a screen. `can`: this computer may be able to, and nobody asked for it. `offers`: somebody asked for it there. With the
 * `key` that it had before. `off`: neither.
 */
export const CountOfferSchema = z.object({
  state: z.enum(["can", "offers", "off"]),
  key: CountKeySchema.optional(),
});
/** From a camera phone, about the computer with this name. `yes` false: no, or not any more. */
export const CountAnswerSchema = z.object({ name: CountNameSchema, yes: z.boolean() });

/** `offer`: how the phone wants to send. `answer`: of the computer to that. `busy`: it can't look for another phone. */
export const CountSignalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("offer"), call: CallSchema, sdp: SdpSchema }),
  z.object({ kind: z.literal("answer"), call: CallSchema, sdp: SdpSchema }),
  z.object({ kind: z.literal("cant"), call: CallSchema, reason: z.enum(["unsupported", "busy"]) }),
]);
export type CountSignal = z.output<typeof CountSignalSchema>;
/** The others come from the computer. */
export const isFromPhone = (data: CountSignal): boolean => data.kind === "offer";
