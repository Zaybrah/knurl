import { Route, Switch } from "wouter";
import { Camera } from "./screens/Camera";
import { Home } from "./screens/Home";
import { Remote } from "./screens/Remote";
import { RoomHome } from "./screens/RoomHome";
import { Scoreboard } from "./screens/Scoreboard";

export function App() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/r/:code">{(p) => <RoomHome code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/scoreboard">{(p) => <Scoreboard code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/remote">{(p) => <Remote code={p.code.toUpperCase()} />}</Route>
      <Route path="/r/:code/camera">{(p) => <Camera code={p.code.toUpperCase()} />}</Route>
      <Route>
        <main>
          <h1>Not found</h1>
          <a href="/">Back to start</a>
        </main>
      </Route>
    </Switch>
  );
}
