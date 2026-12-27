import { lazy, Suspense } from "react";
import { Route, Switch } from "wouter";
import { NotFound } from "./components/NotFound";
import { Camera } from "./screens/Camera";
import { GameRecordScreen } from "./screens/GameRecord";
import { History } from "./screens/History";
import { Home } from "./screens/Home";
import { Join } from "./screens/Join";
import { Privacy } from "./screens/Privacy";
import { Remote } from "./screens/Remote";
import { RoomHome } from "./screens/RoomHome";
import { Scoreboard } from "./screens/Scoreboard";
import { StatsRoute } from "./screens/StatsRoute";

/** Only the owner of a server opens it, so nobody else has to load it. */
const Training = lazy(() => import("./screens/Training"));
/** Only on a phone that is turned on with a link. */
const TrainingPhone = lazy(() => import("./screens/TrainingPhone"));

export function App() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/join" component={Join} />
      <Route path="/privacy" component={Privacy} />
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
      <Route path="/r/:code">{(p) => <RoomHome code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/scoreboard">{(p) => <Scoreboard code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/remote">{(p) => <Remote code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/camera">{(p) => <Camera code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/stats/:id">{(p) => <StatsRoute code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/games">{(p) => <History code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/games/:id">{(p) => <GameRecordScreen code={p.code.toUpperCase()} rawId={p.id} />}</Route>
      <Route>{() => <NotFound />}</Route>
    </Switch>
  );
}
