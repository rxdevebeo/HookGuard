FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git && rm -rf /var/lib/apt/lists/*
# only anvil is needed at runtime
RUN curl -L https://foundry.paradigm.xyz | bash && /root/.foundry/bin/foundryup \
    && cp /root/.foundry/bin/anvil /usr/local/bin/anvil && rm -rf /root/.foundry

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm i --no-save tsx@4

COPY engine engine
COPY api api
COPY client client
COPY web web
COPY config config
COPY contracts/deployments contracts/deployments

ENV PORT=7860 NODE_ENV=production
EXPOSE 7860
CMD ["npx", "tsx", "api/server.ts"]
