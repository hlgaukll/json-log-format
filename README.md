# JSON Log Viewer (Node + Container)

Phien ban nay chay tren Node.js/Express, tach frontend thanh cac file rieng va ho tro deploy bang Docker.

## Cau truc

```text
node-container-version/
  package.json
  src/
    server.js
  public/
    index.html
    assets/
      styles.css
      app.js
  Dockerfile
  docker-compose.yml
```

## Chay local (Node.js 20+)

```bash
npm install
npm start
```

App se chay tai: `http://localhost:8080`

## Chay container

```bash
docker compose up --build
```

App se chay tai: `http://localhost:8080`

## Healthcheck

- `GET /healthz` -> `{"ok": true}`
