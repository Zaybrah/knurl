import { Route, Switch } from "wouter";
import { Camera } from "./screens/Camera";
import { Home } from "./screens/Home";
import { Join } from "./screens/Join";
import { Remote } from "./screens/Remote";
import { RoomHome } from "./screens/RoomHome";
import { Scoreboard } from "./screens/Scoreboard";
import { statsName } from "./routes";
import { Stats } from "./screens/Stats";

export function App() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/join" component={Join} />
      <Route path="/r/:code">{(p) => <RoomHome code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/scoreboard">{(p) => <Scoreboard code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/remote">{(p) => <Remote code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/camera">{(p) => <Camera code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/stats/:name">
        {(p) => {
          const name = statsName();
          return name === null ? <NotFound /> : <Stats code={p.code.toUpperCase()} name={name} />;
        }}
      </Route>
      <Route component={NotFound} />
    </Switch>
  );
}

function NotFound() {
  return (
    <main className="phone">
      <h1 className="phone-title">Page not found</h1>
      <a href="/">Back to the start</a>
    </main>
  );
}
