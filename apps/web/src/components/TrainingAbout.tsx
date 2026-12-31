/** What a visitor should know before a yes: in the question, under Camera settings and at /training/phone. */
export function TrainingAbout() {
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
          <b>Not saved:</b> video, sound, names and the room code.
        </li>
        <li>
          <b>What for:</b> to train and test the camera model that counts the darts. The owner of this server looks at
          the pictures first. Those with a person in them aren't used for training.
        </li>
        <li>
          <b>Who sees it:</b> the owner of this server. The pictures aren't published. The trained camera model is.
        </li>
        <li>
          <b>How long:</b> a year, or until you delete them. What the camera has learned by then stays.
        </li>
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
