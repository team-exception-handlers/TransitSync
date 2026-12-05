# AI contribution: Below 50% AI-generated
# Pin multi-platform manifest digests so rebuilds use the same images.
# Each tag names the image its digest belongs to, so Dependabot can suggest
# newer ones; Docker pulls by the digest. Update both together.
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

# The official non-root build of nginx (Sonar S6471): it runs as the "nginx"
# user (uid 101) and listens on 8080, since ports below 1024 need root.
# The tag is nginxinc/nginx-unprivileged:1.29.2-alpine; update both together.
FROM nginxinc/nginx-unprivileged:1.31.7-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e

COPY --from=build /app/dist /usr/share/nginx/html

# The base image already runs as nginx; stating it keeps the image non-root
# even if the base image changes.
USER nginx

EXPOSE 8080
