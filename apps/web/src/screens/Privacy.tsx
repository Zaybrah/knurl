import { ChevronLeft } from "lucide-react";
import { Link } from "wouter";

/** What Knurl stores and logs, in plain words. Keep in step with docs/privacy.md. */
export function Privacy() {
  return (
    <main className="phone privacy">
      <Link href="/" className="link-back">
        <ChevronLeft aria-hidden="true" /> Knurl
      </Link>
      <h1 className="phone-title">Privacy</h1>
      <p>
        Knurl keeps as little as it needs to run a game. This is what Knurl itself stores and logs, wherever it runs.
      </p>

      <h2>What the server stores</h2>
      <ul>
        <li>
          <b>Rooms:</b> the room code, and when the room was created and last used.
        </li>
        <li>
          <b>Games:</b> the game settings, the player names as they were typed, when the game was played and who won,
          and for every dart where it landed: the segment and, when known, the position on the board (to 0.1 mm). Scores
          and stats are worked out from those darts.
        </li>
        <li>
          Player names are not accounts: there are no sign-ups, passwords or e-mail addresses. Stats are kept per room.
        </li>
        <li>
          A room that nobody has used for 30 days is deleted, together with its games. Training pictures and camera logs
          are kept apart from rooms; see below.
        </li>
        <li>
          <b>Matches between two homes,</b> on a server that has them on: the names that both homes gave their board,
          which room the match belongs to, when it was made, joined and closed, whether the first home is playing in its
          own room, and when somebody of the other home was last there. For each key it keeps the board and when it was
          last used, until the match is stopped. The link and the keys of the devices are secret, so of those the server
          only keeps a code calculated from them, from which nobody can make them. When the first home lets a device in
          at the other board, the server also keeps what kind of device it is, until somebody at that board says that
          it's theirs. The room of a match isn't deleted after 30 days, only closed. It stays, with its games and the
          names in them, until the first home's own room is deleted. The other home can't delete it.
        </li>
        <li>
          <b>For a day, and only in memory:</b> which network address was in which room. It keeps strangers from finding
          rooms by trying codes without shutting out the people who play there. Knurl never writes it to disk, and it is
          gone when the server restarts. The server around Knurl can keep a log of its own; see below.
        </li>
      </ul>

      <h2>What stays on your device</h2>
      <ul>
        <li>
          The camera image is processed on the phone, also by the camera model that counts the darts and by the one that
          checks which number is the 20. Only when someone chose a computer on that phone, pictures of the board go
          there; see below. The phone downloads both from the same Knurl server.{" "}
          <b>Video is never sent to the server,</b> only the darts it scores. It can go straight to the TV if someone
          turns that on, and a phone that was turned on for this also sends still pictures and its camera log; see
          below. With a link from the owner of the server you can also send pictures of your own board; see below. The
          test page /computer-test sends still pictures of the camera straight from a phone to the computer that showed
          it a code: only after a press on the phone, and until somebody presses Stop or closes the page. They don't go
          to the Knurl server, and nothing of them is saved. People in view are in them too. The two find each other as
          for the camera on the TV.
        </li>
        <li>
          The TV's score caller is spoken on the device, with a voice installed on it. It never uses an online voice, so
          no phrase or player name is sent anywhere to be spoken.
        </li>
        <li>
          Knurl sets no cookies, with one exception. When someone says yes to saving pictures, on the camera page or
          with a link, or to sending pictures of their own board, that phone gets one cookie with a key of its own. It's
          only there so that the phone can still stop and delete the pictures later: some browsers, such as Safari,
          forget the rest after a while without a visit. Only this Knurl server gets it, and it isn't used to follow
          anyone. It goes when everything from the phone is deleted, and at the latest a year after its last picture.
          Knurl also keeps a few settings in the browser's storage: on the TV, whether the score caller is on and
          whether it calls finishes; on a camera phone, whether it scores by tapping or with the camera model, and
          whether someone put the tip about light away; on a remote, whether it scores dart by dart or by visit totals.
          A phone that was turned on for this also keeps its key, whether saving is on, the pictures and the log it
          still has to send, and when it last saved pictures of the whole view. It keeps the key after it was turned
          off, too, until everything it sent is deleted: only to ask whether something is left, and to delete that. When
          you send pictures of your own board, it keeps what you haven't sent yet, for at most two days, how far you
          were, and whether you want to hear the sound. When the camera page asked whether it may save pictures, the
          phone keeps the answer. Without an answer it keeps on which days it asked. It also keeps it when somebody
          turned a phone off that the owner chose, so that it isn't asked. A No isn't sent to the server, so when the
          browser forgets it, the page can ask again. While its page is open, a camera phone remembers whether "Show on
          the TV" is on, and can keep the result of a speed measurement that someone started on it. The test page
          /speed-test keeps what it measured, and what kind of device, browser and graphics chip it was, until you start
          it again or clear the browser's data. It doesn't send that. During the check of the 20 it keeps a note that
          this is going on. If the browser closes the page then, the note stays, and the phone doesn't do that check any
          more until someone tries it again, or until the camera model runs in another way. While the camera counts
          darts it keeps a note that its page is open: since when, what it was doing and how often it had looked. The
          note goes when you close the page or put it away. If the browser closes the page by itself, the next page puts
          that in the camera log, and the phone remembers for 12 hours when it happened. When it happens twice in a row,
          the camera works in a slower way that needs less memory for that time, or until you change it. When one way of
          running the camera model doesn't start on the phone, it remembers that for 12 hours, so it doesn't try it each
          time. When the phone's main camera doesn't answer, it remembers that for a day, for the same reason. When
          someone says which number is the 20, the phone can remember that for 12 hours: where the board was in the
          picture, what the check found, and when. No picture. After that it isn't used any more, and it's deleted the
          next time the camera page opens. The app's own files are cached, so it starts quickly and keeps working
          offline. A camera phone also keeps the two models and what runs them, so it downloads them only once. That
          takes up to about 87 MB. A computer that counts for a phone keeps the camera model and what runs it too, so it
          downloads them only once. A phone that tries a new camera model keeps that one too, 12.5 MB more, and until
          when it tries it.
        </li>
        <li>
          For a match between two homes, on a server that has them on, the browser also keeps the key of its board, at
          which board it is, and the code of the room where the device came from, to find the way back. On the device
          where somebody made the link, the link too, to send it again. The key and the link go when the browser hears
          that the match is over. The codes of the two rooms and the number of the board stay, until you clear the
          browser's data.
        </li>
        <li>
          A camera phone can record a log of what the camera model sees, to find out later why a dart was scored wrong
          and to improve the camera. It is off until you start it; a phone that was turned on for this records one by
          itself during games. It holds the darts found in each frame, where the board is in the picture, how large the
          camera's picture is and can be, how light the board is in it, what the phone sent, and the score. It also
          holds what people entered or changed in the score and on which kind of screen, but not who did it; whose turn
          it was, only as a number, and whether that was the computer; how far the board is turned in the picture; how
          fast the camera model works on that phone; whether the phone or a computer looked at each picture, how long
          that took, and why that changed; whether the browser closed the page before by itself, and what that page was
          doing; and the versions of Knurl and of the model. Each line has the exact time. No pictures, player names or
          room code. It stays in the browser's storage on that phone until you delete it, and you save it as a file
          yourself. Only a phone that was turned on for this sends its log to the server, and that log also says what
          kind of phone it is; see below.
        </li>
        <li>Knurl loads nothing from other websites: no analytics, no ads, no fonts or scripts from third parties.</li>
        <li>
          If Knurl is updated while a phone still has darts waiting to be sent, the phone keeps those darts in the tab's
          session storage, so the page can send them after its reload. They are deleted as soon as the reloaded page has
          them, and when the tab is closed.
        </li>
      </ul>

      <h2>The camera on the TV</h2>
      <p>
        Someone can turn on "Show on the TV" on a camera phone. It is off until then, and off again when its camera page
        has been closed.
      </p>
      <ul>
        <li>
          <b>What is shown:</b> live video of a square around the board, only during a game, and it stops when the phone
          can't find the board for 10 seconds. No sound. People at the board can be in view.
        </li>
        <li>
          <b>Who can see it:</b> the people at one screen that shows the score of that room, at the same board. While
          the phone sends pictures, it says "On TV".
        </li>
        <li>
          <b>Where it goes:</b> straight from the phone to that screen, not through the Knurl server. That only works
          when the two can reach each other directly, for example on the same Wi-Fi at home, or through a VPN that
          connects two homes. To find each other, they exchange their network addresses through the server, which
          doesn't keep them.
        </li>
        <li>
          <b>The video isn't saved,</b> not on the phone, not on the TV and not on the server. Training pictures and
          camera logs are separate; see below.
        </li>
      </ul>

      <h2>Counting on a computer</h2>
      <p>
        Someone can let a computer in the room count the darts for a camera phone. It is off until somebody says yes on
        that phone, and off again when its camera page has been closed. This is still being tried out: it's only there
        with something extra behind the address of the page on the computer.
      </p>
      <ul>
        <li>
          <b>What goes to it:</b> still pictures of a square around the board, several a second, during a game and only
          while that computer counts. When the phone counts by itself, nothing goes out. No sound. People at the board
          can be in view. While pictures go out, the phone says "Computer" with its number.
        </li>
        <li>
          <b>Where they go:</b> straight from the phone to that computer, not through the Knurl server. That only works
          when the two can reach each other directly, for example on the same Wi-Fi at home, or through a VPN that
          connects two homes. To find each other, they exchange their network addresses through the server, which
          doesn't keep them.
        </li>
        <li>
          <b>They aren't saved</b> on that computer. It looks at a picture and tells the phone where it sees the board
          and the darts. The last one can stay in its memory until the page is closed. Training pictures are separate;
          see below.
        </li>
        <li>
          <b>Which computer:</b> the server gives it a number for as long as its page is open, and the phone asks about
          that number. The server keeps that only in its memory. The tab on the computer keeps a key for it until you
          close that tab, and the phone remembers which computer it said yes to until its camera page is closed.
        </li>
      </ul>

      <h2>Playing from two homes</h2>
      <p>
        This only exists on a server whose owner has turned it on. Then "Play from two homes" stands beside "Past
        games".
      </p>
      <p>
        Two homes can play together when one sends the other a link. The match then gets a room of its own. In it, each
        home sees the names of the players, every score, where each dart landed and how sure the camera was, the names
        of the boards, and which kinds of devices are connected at the other board.
      </p>
      <ul>
        <li>
          <b>No video, sound or pictures</b> go to the other home, and the other home doesn't get into the first home's
          own room or see its past games.
        </li>
        <li>
          <b>The room closes</b> when one of the two stops. The games stay, also with the names and darts of the other
          home, for as long as the first home's own room exists: that can be years when it is used. They are deleted
          together with that room, 30 days after it was last used. The other home can't delete them itself. Whoever has
          the link or the code of the match room can still see them.
        </li>
        <li>
          <b>When a device asks to be at a board,</b> the server can remember its network address for that match, so
          that nobody can keep asking after a no. Only in memory: Knurl never writes it to disk, and it is gone when the
          server restarts.
        </li>
      </ul>

      <h2>Training pictures and camera logs</h2>
      <p>
        The person who runs a Knurl server can save pictures and camera logs, to test and train the camera model. This
        is off unless they set a private code. Then a phone only saves them after somebody turned it on:
      </p>
      <ul>
        <li>
          <b>A phone that the owner chose,</b> with that code or with a link that they made for one phone.
        </li>
        <li>
          <b>Any other camera phone,</b> if the owner lets the camera page ask. It asks with a Yes and a No, and no
          pictures or logs are sent before a Yes or after a No. It can also be turned on under Camera settings. On
          knurl.gerritbergsma.nl the camera page asks this.
        </li>
      </ul>
      <p>About both:</p>
      <ul>
        <li>
          <b>What is saved:</b> during a game, a picture of the board after each dart, when the darts come out, when
          someone changes the score, and when the board is empty. It shows the board with some wall around it. If the
          phone can't find the board, it can save the whole middle of the camera's view, with more of the room in it: at
          most 5 times an hour for each phone. Not on a phone that was turned on by its user on the camera page: that
          one only saves the square around the board.
        </li>
        <li>
          <b>People can get in a picture,</b> for example an arm, a hand or a face. While a phone saves pictures, its
          camera page says "Saving pictures". Before it makes the first one, the server tells the other screens in the
          room, and then the TV says "Camera saves pictures". The server can't check that the TV really shows it: on a
          bad connection it can come later, or not at all. When the phone notices that it has no connection to the room,
          it makes no new pictures.
        </li>
        <li>
          <b>The camera log:</b> during a game, which darts the camera saw and when, where the board was in the picture,
          how large that picture is, how light the board is in it, what the phone sent, and the score. It also holds
          what people entered or changed in the score and on which kind of screen, but not who did it; whose turn it
          was, only as a number, and whether that was the computer; how far the board is turned in the picture; how fast
          the camera model works on that phone; whether the phone or a computer looked at each picture, how long that
          took, and why that changed; and the versions of Knurl and of the model. Each line has the exact time. No
          pictures, player names or room code.
        </li>
        <li>
          <b>About the phone,</b> at the start of each log: the browser and the system, with their versions; the model
          of the phone, if the browser gives it (often on Android; on an iPhone only that it's an iPhone); whether the
          page was open inside another app, such as WhatsApp; how many cameras are on the back and which one was used;
          and how large the camera's pictures were when it started, and how large they can be. It's used to find out on
          which phones the camera works well. It's only kept when the text before the Yes named it, or when the owner
          turned on the phone with the code. It doesn't have a name that somebody gave the phone. The number for the
          phone does show what came from the same phone.
        </li>
        <li>
          <b>With the pictures and logs,</b> the server keeps the score, what the camera saw, the date and time, and a
          number for the phone. It keeps no player names, room code, network address or name that somebody gave the
          phone with them. Until 2 days after the last picture or log, it remembers which game they belong to, so that
          corrections and what is sent later are included.
        </li>
        <li>
          <b>Where they go:</b> to the Knurl server you play on. Whoever has the private code can look at them, download
          them and delete them. On knurl.gerritbergsma.nl they are only used to test and train the camera model. What
          comes from a phone that was turned on with a link is only used for testing, unless its user said that training
          is fine too. Whoever turns it on, on the camera page, also says yes to training. Pictures with a person in
          them aren't used to train the camera. The owner doesn't publish the pictures and logs; the trained model is
          published. On another server, its owner decides.
        </li>
        <li>
          <b>An AI service helps on knurl.gerritbergsma.nl.</b> That is Droid, made by Factory, with an AI model made by
          Anthropic. It looks at pictures and logs, for example to mark where the darts are, and it can see people who
          are in a picture. So the pictures and logs also go to those two companies, and Factory keeps them in the
          history of the service. We don't know how long the companies keep them, or what else they do with them.
          Deleting in Knurl doesn't delete them there. The AI service only gets pictures and logs of people who knew
          this when they said yes. Of phones that were turned on on the camera page and of pictures of somebody's own
          board, it only gets what the owner chose for training or testing. On another server, its owner can also show
          pictures and logs to others, such as an AI service.
        </li>
        <li>
          <b>Before 2 January 2027</b> this page didn't say that. By then the AI service had already looked at pictures
          and logs from phones that the owner turned on, or that were turned on with a link for one phone. Copies can
          still be at the two companies.
        </li>
        <li>
          <b>How long:</b> pictures and logs from phones that were turned on on the camera page are deleted from the
          server a year after they were made. The others stay there until someone deletes them. They are not deleted
          together with the room.
        </li>
        <li>
          <b>Copies:</b> the owner of the server can download the pictures and logs, or have them fetched to a computer
          automatically. When a phone's user deletes everything, or no longer allows training, that holds on the server
          at once. Copies that are fetched automatically follow the next time that happens. That also holds for what is
          deleted after a year. Others only change when the owner does it. Deleting doesn't undo training that was
          already done: what the camera model has learned stays. Copies at the companies behind the AI service aren't
          deleted.
        </li>
        <li>
          <b>What stays after deleting:</b> of each deleted picture and part of a log the server keeps a fingerprint for
          a year, so that it can't come back: a short code, calculated from the file. Nobody can make the picture or the
          log from it, or see what was in it. It also remembers for 2 days that an evening was deleted, so that what is
          sent later doesn't bring it back. Was the evening downloaded before? Then it remembers the numbers of the
          phones that were in it, until someone deletes everything from that phone: so a later delete also reaches
          copies that are fetched automatically. For a year it also remembers which evenings and phones something was
          deleted from, only by their numbers, for the same reason.
        </li>
        <li>
          <b>Stop or delete:</b> turn off "Save pictures and camera log" under Camera settings on that phone, or open
          /training/phone there. You can also delete everything from that phone from the server there. Did you clear the
          browser's data on that phone? Then it can't delete them any more, and only the person who runs the server
          can.{" "}
        </li>{" "}
        <li>
          <b>Are you in a picture?</b> The quickest way is to ask whoever used the phone: they can delete everything
          from it from the server, on that phone, at /training/phone. Or ask the person who runs the server. For
          knurl.gerritbergsma.nl you do that on <a href="https://github.com/Zaybrah/knurl/issues">GitHub</a>. What you
          write there is public, so don't put a picture, a name or an address in it. Say on which day and from about
          when until when you played, and what the board and the wall around it look like. The pictures are kept without
          names, so there is nothing else to find them by. Copies at the companies behind the AI service aren't deleted
          by that.
        </li>
        <li>
          <b>A limit for each phone,</b> so that nobody can fill the server. For phones that were turned on on the
          camera page, it remembers for a day how much came from each phone and each network address. That's only in
          memory, and never written to disk. For 2 days it also keeps in which rooms such a phone was the camera. The
          room codes are scrambled, and only the person who runs the server could work them out.
        </li>
        <li>
          <b>A link for one phone</b> works once and for 48 hours. Until then the server keeps a code calculated from
          it, from which nobody can make the link.
        </li>
      </ul>

      <h2>Darts that you send from your own board</h2>
      <p>
        The person who runs a Knurl server can share a link to ask for pictures of other boards. Without such a link
        this doesn't exist. Whoever opens it is asked first: no pictures are sent before a Yes or after a No, and a No
        isn't saved. Opening the page is noted in the logs, as with every page: see "What Knurl's logs keep" and "The
        server it runs on".
      </p>
      <ul>
        <li>
          <b>What is saved:</b> the photos that you take of the empty board, a picture of it from where the phone stands
          before each turn, and a picture after each dart. It can also take one when the light on the board changes.
          Only the square around the board, with some wall around it. When the camera doesn't find the board in a photo,
          you choose that square yourself. The rest of a photo never leaves your phone, and neither do the place and the
          time that your phone may have put in it.
        </li>
        <li>
          <b>With the pictures,</b> the server keeps where the camera model saw the darts and the board; how large the
          camera's picture was; whether you have sent this board before; the date and time, and how long each part took;
          the versions of Knurl and of the model; and a number for the phone. No name, room code or network address is
          kept with them, and no sound or video.
        </li>
        <li>
          <b>About your phone,</b> once for each session: the browser and the system, with their versions; the model of
          the phone, if the browser gives it (often on Android; on an iPhone only that it's an iPhone); whether the page
          was open inside another app, such as WhatsApp; how many cameras are on the back and which one was used; and
          how large the camera's pictures were when it started, and how large they can be. It's used to find out on
          which phones the camera works well. It's only kept when the text before the Yes named it. It doesn't have a
          name that somebody gave the phone. The number for the phone does show what came from the same phone.
        </li>
        <li>
          <b>People can get in a picture,</b> for example an arm, a hand or a face. You see every picture before it's
          sent, and can delete it first. Is somebody else in one? Only send it if they're fine with it.
        </li>
        <li>
          <b>When it's sent:</b> a photo of the board when you choose Use this photo, and the pictures of your darts
          when you choose Send these pictures. What is kept about your phone goes with them. Until then it's all only on
          your phone. What you don't send is deleted from it after two days, or the next time you open the page after
          that.
        </li>
        <li>
          <b>What for, and who sees it:</b> they are used to test and train the camera model. Whoever has the private
          code of the server can look at them, download them and delete them. On knurl.gerritbergsma.nl an AI service
          marks the darts, so the pictures and what is kept with them also go to the two companies named above. Pictures
          with a person in them aren't used to train the camera. The owner doesn't publish the pictures; the trained
          model is published. On another server, its owner decides.
        </li>
        <li>
          <b>How long:</b> on the server a year after they were made, or until you delete them. Copies at the companies
          behind the AI service aren't deleted.
        </li>
        <li>
          <b>Delete them from the server:</b> open /send-darts again on the same phone, in the same browser. That also
          works when the link was stopped. Did you clear the browser's data? Then only the person who runs the server
          can delete them.
        </li>
        <li>
          <b>Saying yes here doesn't turn on</b> "Save pictures and camera log" during games.
        </li>
        <li>
          <b>The link</b> works for a number of sessions and until a date. The server keeps how many were used.
        </li>
      </ul>
      <p>
        What stands above about copies, about what stays after deleting, about being in a picture and about a limit for
        each phone also holds for these pictures.
      </p>

      <h2>What Knurl's logs keep</h2>
      <ul>
        <li>
          <b>Requests:</b> the method, the path with room codes and player names replaced, and the network part of the
          client address (for example 203.0.113.0/24). Whoever runs the server can set Knurl to keep the full address,
          or none. The server around Knurl can keep a log of its own; see below.
        </li>
        <li>
          <b>Errors from browsers:</b> when a screen fails, the page sends the error message, where in the code it
          happened, which kind of screen it was (not the room code), the app version and the browser's user agent. No
          address is logged for these reports.
        </li>
        <li>
          On the demo, and with the Compose files in the repository, logs are rotated: old lines are deleted once the
          log reaches its size limit.
        </li>
      </ul>

      <h2>The server it runs on</h2>
      <p>The server that hosts Knurl can keep logs of its own, which Knurl does not control.</p>
      <p>
        The server of knurl.gerritbergsma.nl keeps a technical log of requests that take 10 milliseconds or longer. It
        has the full internet address, the time, and the address of the page or the data that was asked for. That can
        have a room code or a player's name in it. So the log can also show that somebody opened a page, whatever they
        chose there. Cookies, the kind of browser and the key of a link for one phone aren't in it. Every night all but
        the last 1,000 lines are deleted, counted over all websites on that server. So how long a line stays depends on
        how busy the server is. Deleting a room or pictures in Knurl doesn't remove lines from this log.
      </p>

      <h2>Running Knurl yourself</h2>
      <p>
        If you host Knurl yourself, all of this stays on your own server, and you decide what to keep. Check what your
        own reverse proxy writes to its access log too. See{" "}
        <a href="https://github.com/Zaybrah/knurl/blob/main/docs/self-hosting.md">self-hosting</a>.
      </p>

      <h2>Questions</h2>
      <p>
        Open an issue on <a href="https://github.com/Zaybrah/knurl/issues">GitHub</a>.
      </p>
    </main>
  );
}
