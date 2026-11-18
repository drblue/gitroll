FROM node:24-bookworm-slim

WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node src/ ./src/

ENV GITROLL_HOST=0.0.0.0 \
	GITROLL_PORT=3000 \
	GITROLL_DATABASE=/app/data/git-invited.sqlite

USER node
EXPOSE 3000
CMD ["node", "src/main.ts"]
