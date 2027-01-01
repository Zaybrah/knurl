import { copiesStay, type Ai } from "../training/whoSees";

/** In the question itself, right before the buttons: who gets the pictures besides the owner. `session`: of a board session. */
export function WhoElse({ ai, session = false }: { ai: Ai; session?: boolean }) {
  if (ai === null)
    return (
      <p>
        <b>The owner of this server can show {session ? "them" : "the pictures and the log"} to others,</b> such as an
        AI service{session && " that marks the darts"}. They can see people who are in a picture too. Copies can stay
        with them, also after you delete them here.
      </p>
    );
  return (
    <p>
      <b>
        {session ? "An AI service marks the darts in them," : "An AI service looks at the pictures and the log too,"}
      </b>{" "}
      and can see people who are in a picture. So they also go to the makers of that service: {ai}. Copies can stay
      there, also after you delete them here.
    </p>
  );
}

/** What for, who sees it and how long: the same wherever somebody can say yes. */
export function WhoAndHowLong({ ai, session = false }: { ai: Ai; session?: boolean }) {
  return (
    <>
      <li>
        <b>What for:</b> to train and test the camera model that counts the darts.{" "}
        {ai !== null &&
          `An AI service helps with that: it marks the darts${session ? "" : ", and looks for what goes wrong"}. It only gets what the owner of this server chose for training or testing. `}
        Pictures with a person in them aren't used to train the camera.
      </li>
      <li>
        <b>Who sees it:</b>{" "}
        {ai === null
          ? "the owner of this server, and others that the owner shows it to, such as an AI service. The owner doesn't publish the pictures. The trained camera model can be published."
          : `the owner of this server, ${ai}. We don't know how long copies stay there, or what else happens with them. The owner doesn't publish the pictures. The trained camera model is published.`}
      </li>
      <li>
        <b>How long:</b> on this server a year, or until you delete them. {copiesStay(ai)} What the camera has learned
        by then stays.
      </li>
    </>
  );
}

/** What a visitor should know before a yes: in the question, under Camera settings and at /training/phone. */
export function TrainingAbout({ ai }: { ai: Ai }) {
  return (
    <details className="training-about">
      <summary>What is saved, who sees it and how long</summary>
      <ul>
        <li>
          <b>Saved:</b> a picture after each dart, when the darts come out, when somebody changes the score, and of the
          empty board. Only the square around the board, with some wall around it. And a log of what the camera saw, the
          score and what people changed in it.
        </li>
        <li>
          <b>About this phone:</b> which kind it is, the browser and the system with their versions, whether this page
          is open inside another app, how many cameras it has on the back, which one was used, and how large its
          pictures are and can be. Also how fast the camera model works on it. That shows on which phones the camera
          works well.
        </li>
        <li>
          <b>Not saved:</b> video, sound, names and the room code.
        </li>
        <WhoAndHowLong ai={ai} />
        <li>
          <b>While it's on,</b> this phone says "Saving pictures" and the TV says "Camera saves pictures".
        </li>
        <li>
          <b>Are children playing?</b> Ask their parents first.
        </li>
        <li>
          <b>One cookie,</b> only after a Yes: a key with which this phone can stop and delete later. It goes when you
          delete everything, and at the latest a year after the last picture.
        </li>
        <li>It uses data. Use Wi-Fi if yours is limited.</li>
      </ul>
      {/* Another page here would stop the camera. */}
      <p>
        <a href="/privacy" target="_blank" rel="noopener">
          How Knurl handles your data
        </a>
      </p>
    </details>
  );
}
