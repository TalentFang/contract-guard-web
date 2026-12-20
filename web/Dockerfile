# 仅复制 web/ 目录（构建上下文为仓库根，Dockerfile 位于 web/）
FROM node:22-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=5173

WORKDIR /app

COPY web/ ./

# 非 root 运行；静态文件只需可读
USER node

EXPOSE 5173

CMD ["node", "server.mjs"]
