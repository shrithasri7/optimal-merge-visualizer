# Multistage build: build React app, then serve with Flask + Gunicorn

# Stage 1: Frontend build
FROM node:18-alpine AS ui-build
WORKDIR /app
COPY visualizer-ui/package.json visualizer-ui/package-lock.json ./visualizer-ui/
RUN --mount=type=cache,target=/root/.npm npm --prefix visualizer-ui ci
COPY visualizer-ui ./visualizer-ui
RUN npm --prefix visualizer-ui run build

# Stage 2: Backend runtime
FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1
WORKDIR /app

# Install system deps (optional, kept minimal)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Copy backend
COPY server ./server
# Copy built frontend into expected static dir
COPY --from=ui-build /app/visualizer-ui/dist ./visualizer-ui/dist

# Install Python deps
COPY server/requirements.txt ./server/requirements.txt
RUN pip install --no-cache-dir -r server/requirements.txt

EXPOSE 5000
CMD ["gunicorn", "-w", "2", "-b", "0.0.0.0:5000", "server.app:app"]
