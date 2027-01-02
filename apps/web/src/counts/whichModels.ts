/**
 * The files of models that may look on a computer for a phone that runs another one. None yet: two models can see one dart in
 * two places, and then it counts twice or not at all when the phone takes over. A model only comes in here after both took
 * turns on whole games.
 */
const ON_A_COMPUTER: readonly string[] = [];

/** Whether the computer may look for this phone, with the model that each of them runs. */
export const mayLook = (computer: string, phone: string, allowed = ON_A_COMPUTER): boolean =>
  computer === phone || allowed.includes(computer);
