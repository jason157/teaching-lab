FROM node:18-alpine
WORKDIR /app
COPY . .
ENV NODE_ENV=production
# 云托管平台会注入 PORT 环境变量，server.js 已监听 process.env.PORT
EXPOSE 3000
CMD ["node", "server.js"]
