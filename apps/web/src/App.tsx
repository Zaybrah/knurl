import { RoleSchema } from "@knurl/protocol";
import { lazy, Suspense } from "react";
import { Route, Switch } from "wouter";
import { NotFound } from "./components/NotFound";
import { Camera } from "./screens/Camera";
import { GameRecordScreen } from "./screens/GameRecord";
import { History } from "./screens/History";
import { Home } from "./screens/Home";
import { Join } from "./screens/Join";
import { JoinMatch } from "./screens/JoinMatch";
import { Privacy } from "./screens/Privacy";
import { Remote } from "./screens/Remote";
import { RoomHome } from "./screens/RoomHome";
import { Scoreboard } from "./screens/Scoreboard";
import { StatsRoute } from "./screens/StatsRoute";
import { TwoHomes } from "./screens/TwoHomes";

/** Only the owner of a server opens it, so nobody else has to load it. */
const Training = lazy(() => import("./screens/Training"));
/** Only on a phone that is turned on with a link. */
const TrainingPhone = lazy(() => import("./screens/TrainingPhone"));
const CameraTest = lazy(() => import("./screens/CameraTest"));
const SpeedTest = lazy(() => import("./screens/SpeedTest"));
const ComputerTest = lazy(() => import("./screens/ComputerTest"));
const SendDarts = lazy(() => import("./screens/SendDarts"));

export function App() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/join" component={Join} />
      <Route path="/privacy" component={Privacy} />
      <Route path="/m/:room">{(p) => <JoinMatch key={p.room} room={p.room.toUpperCase()} />}</Route>
      <Route path="/training">
        {() => (
          <Suspense fallback={<main className="phone" aria-busy="true" />}>
            <Training />
          </Suspense>
        )}
      </Route>
      <Route path="/training/phone">
        {() => (
          <Suspense fallback={<main className="phone" aria-busy="true" />}>
            <TrainingPhone />
          </Suspense>
        )}
      </Route>
      <Route path="/send-darts">
        {() => (
          <Suspense fallback={<main className="phone" aria-busy="true" />}>
            <SendDarts />
          </Suspense>
        )}
      </Route>
      <Route path="/camera-test">
        {() => (
          <Suspense fallback={<main className="phone" aria-busy="true" />}>
            <CameraTest />
          </Suspense>
        )}
      </Route>
      <Route path="/speed-test">
        {() => (
          <Suspense fallback={<main className="phone" aria-busy="true" />}>
            <SpeedTest />
          </Suspense>
        )}
      </Route>
      <Route path="/computer-test">
        {() => (
          <Suspense fallback={<main className="phone" aria-busy="true" />}>
            <ComputerTest />
          </Suspense>
        )}
      </Route>
      <Route path="/r/:code">{(p) => <RoomHome code={p.code.toUpperCase()} />}</Route>
      {/* With a key: a device can go from one room to another, and then nothing of the first one may stay. */}
      <Route path="/r/:code/scoreboard">{(p) => <Scoreboard key={p.code} code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/remote">{(p) => <Remote key={p.code} code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/camera">{(p) => <Camera key={p.code} code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/two-homes/:role">
        {(p) => {
          const role = RoleSchema.safeParse(p.role);
          return role.success ? <TwoHomes key={p.code} code={p.code.toUpperCase()} role={role.data} /> : <NotFound />;
        }}
      </Route>
      <Route path="/r/:code/stats/:id">{(p) => <StatsRoute code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/games">{(p) => <History code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/games/:id">{(p) => <GameRecordScreen code={p.code.toUpperCase()} rawId={p.id} />}</Route>
      <Route>{() => <NotFound />}</Route>
    </Switch>
  );
}
