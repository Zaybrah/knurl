# Deploying on Dokploy

The public demo at <https://knurl.gerritbergsma.nl> runs on a self-hosted [Dokploy](https://dokploy.com) server. Dokploy builds the image from this repository's `Dockerfile` and redeploys when `main` changes. There is no CI pipeline in between. This page describes that setup so you can check it, rebuild it, or copy it for your own server. It contains no secrets.

## What runs where

| Dokploy item | Setting                                                                    |
| ------------ | -------------------------------------------------------------------------- |
| Project      | `Knurl`, environment `production`                                          |
| Application  | `knurl`, a single container (one replica)                                  |
| Source       | GitHub provider, repository `Zaybrah/knurl`, branch `main`, build path `/` |
| Build        | Build type Dockerfile, file `./Dockerfile`, context the repository root    |
| Deploys      | Autodeploy on push to `main`                                               |
| Domain       | `knurl.gerritbergsma.nl`, path `/`, container port `8080`, HTTPS on        |
| Certificate  | Let's Encrypt (Dokploy's Traefik issues and renews it)                     |
| Volume       | Named volume `knurl-demo-sqlite` mounted at `/data`                        |
| Health check | Swarm health check on `GET /healthz`, see below                            |
| Logs         | `json-file` log driver, at most 3 files of 10 MB, see below                |

HTTPS is required, not optional: browsers only give a page camera access in a secure context, and the phone camera is how Knurl scores throws.

## Environment

Set these on the application's Environment tab. None of them are secret.

```sh
NODE_ENV=production
PORT=8080
HOST=0.0.0.0
DATABASE_PATH=/data/knurl.db
LOG_LEVEL=info
TRUST_PROXY=1
```

`PUBLIC_DIR`, the folder with the built web app, is set in the `Dockerfile`, so it isn't repeated here. `DATABASE_PATH` must point inside `/data`, otherwise the SQLite database is lost on every redeploy.

`TRUST_PROXY=1` (also the image default) tells the server that exactly one reverse proxy, Dokploy's Traefik, sits in front of it. The server then takes the client address that Traefik appended to `X-Forwarded-For`, so a client can't dodge the room-creation limit (`ROOMS_PER_MINUTE`, default 10 per address) by sending its own header. This only holds while Traefik is the only way in: don't publish the container's port 8080 on the host. `ROOM_TTL_DAYS` (default 30) controls when unused rooms are deleted; the demo keeps the defaults for both.

To offer the experimental camera model, add `KNURL_CAMERA_MODEL=true` under **Build-time Arguments** on the same tab (not as an environment variable: the running server doesn't read it) and redeploy. See [self-hosting](../docs/self-hosting.md#camera-model-experimental).

## Health check

Under Advanced, Swarm settings, the application has this health check:

```json
{
  "Test": [
    "CMD",
    "node",
    "-e",
    "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
  ],
  "Interval": 30000000000,
  "Timeout": 5000000000,
  "StartPeriod": 20000000000,
  "Retries": 3
}
```

The durations are in nanoseconds: 30 s, 5 s and 20 s. It uses `node` instead of `curl` or `wget` because the image is guaranteed to have Node but not those tools.

## Log size limit

Docker keeps a container's output in a log file on the server, and by default that file has no size limit. Under Advanced, Swarm settings, the application sets a log driver with rotation:

```json
{
  "Name": "json-file",
  "Options": { "max-size": "10m", "max-file": "3" }
}
```

Each container then keeps at most three files of 10 MB. The setting applies to this application only; it doesn't change the Docker daemon or other projects. It takes effect on the next deploy, so redeploy after changing it.

## What the image must provide

The setup above relies on the `Dockerfile` to:

- sit at the repository root and build from the root context;
- use Node.js 24 or newer as its runtime, with `node` on the `PATH`;
- listen on port 8080 by default and set `PUBLIC_DIR`;
- create `/data` and make it writable by the user the server runs as. A new named volume copies that folder's ownership the first time it is mounted, so SQLite can write to it.

## Setting it up from scratch

1. In Dokploy, create a project and add an Application (not a Compose service).
2. On General, choose the GitHub provider, the repository, branch `main` and build path `/`. Choose build type Dockerfile with `./Dockerfile`.
3. On Environment, add the variables above.
4. On Advanced, Volumes, add a volume mount: a named volume of your choice mounted at `/data`.
5. On Advanced, Swarm settings, add the health check and the log driver above.
6. On Domains, add your host with path `/`, container port `8080`, HTTPS on and certificate Let's Encrypt. The host's DNS record must already point at the server.
7. Click Deploy and watch the build log. When it finishes, `https://<your host>/healthz` should answer.
8. On General, turn on Autodeploy so every push to `main` redeploys.

## Rolling back a broken deploy

Dokploy's built-in rollback needs a rollback registry, which this server doesn't use, and Redeploy always rebuilds the newest commit of the branch. To go back to a known good build, deploy from a temporary branch instead:

1. Find the last good commit: the deployments list on the application shows the commit of each deploy.
2. Push a branch at that commit: `git push origin <good-sha>:refs/heads/demo/last-good`. Create it only when you need it.
3. In Dokploy, on the application's General tab, change the branch from `main` to `demo/last-good`, save, and click Deploy. Check that `/healthz` answers and a room can be created.
4. Fix `main`. When the fix is merged, switch the branch back to `main`, deploy, and check the site again.
5. Delete the temporary branch: `git push origin --delete demo/last-good`.

The SQLite volume is kept across all of this. An older build reads the same database, so roll back only to builds that understand its current schema.

**With training pictures,** going back to a build from before phones could be turned on with a link needs some care. Nothing here is about the games.

- **First download the evenings that have only a camera log.** A build from before the camera logs drops those evenings when it starts. The other evenings and all pictures stay.
- **Don't download anything at `/training` while the older build runs.** It doesn't know which phones are only for testing, so it puts everything in the folder for training. The [script that fetches evenings](../docs/self-hosting.md#fetching-them-with-a-script) stops by itself then.
- **After going forward again it is right:** what is only for testing stays marked in the database all the time.

## Data and backups

All state lives in the SQLite file in the `knurl-demo-sqlite` volume. Redeploys keep it; deleting the volume wipes it, and so does a cleanup of unused volumes in Dokploy while the application is stopped. Training pictures, if you collect them, are in the same volume and are not in the copy below: [download them](../docs/self-hosting.md#training-pictures). To take a consistent copy, stop the application in Dokploy, copy the volume's files, then start it again. On the server:

```sh
docker run --rm -v knurl-demo-sqlite:/data -v "$PWD":/backup alpine sh -c 'cp /data/knurl.db* /backup/'
```

## Sharing a server with other apps

The demo shares its Dokploy server with other projects. Make changes only inside the `Knurl` project: don't edit other projects, server settings, Traefik configuration or registries. Keep the Dokploy API key out of this repository, pull requests and logs.
