FROM ubuntu:26.10

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    gnome-shell gnome-backgrounds adwaita-icon-theme fonts-cantarell \
    dbus dbus-user-session libglib2.0-bin gettext zip nodejs npm \
    python3 python3-gi gir1.2-glib-2.0 \
  && rm -rf /var/lib/apt/lists/*
