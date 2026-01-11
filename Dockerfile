# Build Stage
FROM node:20-slim AS builder
WORKDIR /usr/src/app
COPY package*.json ./
# Install ALL dependencies (including devDependencies) for build
RUN npm install
COPY . .
# Build TypeScript
RUN npm run build

# Production Stage
FROM node:20-slim
WORKDIR /usr/src/app
COPY package*.json ./
# Install only production dependencies
RUN npm install --only=production
# Copy built assets from builder stage
COPY --from=builder /usr/src/app/dist ./dist
# Copy other necessary files (if any, e.g. evidence_store structure)
# COPY --from=builder /usr/src/app/evidence_store ./evidence_store 

ENV PORT 8080
ENV NODE_ENV production
EXPOSE 8080

CMD [ "npm", "start" ]
