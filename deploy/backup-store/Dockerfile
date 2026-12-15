FROM rclone/rclone:1.76.0 AS rclone
FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
RUN apk add --no-cache openssl
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
WORKDIR /app
COPY protocol.mjs server.mjs admin.mjs ./
USER node
CMD ["node", "server.mjs"]
