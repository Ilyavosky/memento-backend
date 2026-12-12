# Despliegue sencillo en una EC2

Este Compose levanta cuatro servicios: Caddy (HTTPS y proxy), frontend estático, API Express y un worker separado. MongoDB Atlas, Supabase y R2 siguen siendo servicios externos; no se crea otra base de datos en la EC2.

## Antes de desplegar

1. `momento.myuspot.org` ya apunta a EC2. Caddy puede obtener y renovar HTTPS si el DNS resuelve a la instancia y los puertos 80/443 están accesibles. Para una prueba solo con IP, define `APP_DOMAIN=http://IP_PUBLICA`; será HTTP y no habilitará Google Drive OAuth.
2. En el Security Group de EC2 permite entrada TCP 80 y 443. Conserva SSH 22 limitado a tu IP. No publiques 3000: API y worker se comunican por la red interna de Compose. [Reglas de puertos de EC2](https://docs.aws.amazon.com/us_en/AWSEC2/latest/UserGuide/security-group-rules-reference.html).
3. En el frontend, configura en `deploy.env.example` las dos variables `VITE_SUPABASE_*`. La clave Vite debe ser la anon/publishable, nunca la `service_role`.
4. Antes de subir el backend, desde `memento-backend` revisa `npx supabase migration list --linked`. Si `20261212000000` sigue pendiente, aplica la migración con `npx supabase db push`. No vuelvas a ejecutar migraciones de Mongo si Atlas ya muestra todas como aplicadas.
5. En Supabase Auth registra `https://TU_DOMINIO/**` entre las URLs de redirección permitidas y usa `https://TU_DOMINIO` como Site URL. En R2 agrega `https://TU_DOMINIO` a `AllowedOrigins` y deja `PUT`, `GET`, `HEAD`, `Content-Type` y `ETag` habilitados.
6. Si usarás Drive, establece `DRIVE_REDIRECT_URI=https://TU_DOMINIO/api/drive/oauth/callback` y registra esa URL exacta como redirect autorizado en el cliente OAuth de Google. Genera `DRIVE_TOKEN_ENCRYPTION_KEY` con `openssl rand -hex 32` y guárdala junto a los otros secretos.

## Verificar acceso a MongoDB Atlas

En Atlas, agrega la IP pública de salida actual de la EC2 (`18.225.101.41/32`) a **Network Access**. Si esa IP no es una Elastic IP, puede cambiar al detener e iniciar la instancia; en ese caso, actualiza el registro DNS del dominio y la lista de acceso de Atlas. [Comportamiento de IP pública de EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-instance-addressing.html).

## Conectarse y comprobar Docker en la EC2

Conéctate con los datos que compartiste:

```powershell
ssh -i .\db-pruebitas-key.pem ubuntu@ec2-18-225-101-41.us-east-2.compute.amazonaws.com
```

Ya dentro de Ubuntu, confirma si Docker Engine y Compose ya están instalados:

```sh
sudo docker --version
sudo docker compose version
```

Si alguno no existe, instala Docker Engine y Compose desde el repositorio APT oficial para Ubuntu. Docker recomienda ese método para instalaciones administradas; no hace falta Docker Desktop en la EC2. [Instrucciones oficiales](https://docs.docker.com/engine/install/ubuntu/).

```sh
sudo apt update
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
CODENAME="${UBUNTU_CODENAME:-$VERSION_CODENAME}"
ARCH="$(dpkg --print-architecture)"
printf 'Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: %s\nComponents: stable\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/docker.asc\n' "$CODENAME" "$ARCH" | sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker --version
sudo docker compose version
```

Los comandos posteriores usan `sudo docker`, para no depender de que `ubuntu` pertenezca al grupo privilegiado `docker`.

## Identificar y detener lo que ya corre en EC2

Primero conéctate y ejecuta comandos de solo lectura:

```sh
sudo ss -ltnp | grep -E ':(80|443|3000|5173)\b' || true
ps -eo pid,ppid,user,lstart,args | grep -E '[n]ode|[p]m2|[n]ginx|[h]ttpd|[c]addy'
sudo systemctl list-units --type=service --all | grep -Ei 'memento|node|pm2|nginx|httpd|caddy' || true
sudo docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
pm2 list 2>/dev/null || true
```

Esto permite ver si está bajo systemd, PM2, Docker o como proceso Node manual, y qué proceso ocupa 80/443/3000. Guarda la salida y la configuración del servicio antes de tocarlo. Detén únicamente la unidad o el proceso que hayas identificado:

```sh
sudo systemctl disable --now NOMBRE_REAL.service
```

Si está gestionado por PM2, usa `pm2 delete NOMBRE_REAL` y luego `pm2 save`` con el usuario que lo ejecuta. Si ya está en Docker, detén solo el contenedor identificado con `sudo docker stop NOMBRE_REAL`. Si se inició manualmente, envía `kill -TERM PID_REAL` y vuelve a revisar `ss` y `ps`. No uses `pkill node` ni mates procesos por nombre: podrías parar otros servicios. Si solo está ocupado el 80/443, identifica también el proxy anterior (Nginx/Apache) y detenlo antes de iniciar Caddy.

## Empaquetar desde Windows y copiar con SCP

Ejecuta esto en PowerShell desde `Documents/Hackathons/Memento`, donde están ambos repos. `git archive` envía solo archivos versionados; no copia `.env`, `node_modules`, `dist` ni `output`.

```powershell
$release = Get-Date -Format "yyyyMMdd-HHmmss"
$ec2Target = "ubuntu@ec2-18-225-101-41.us-east-2.compute.amazonaws.com"
$key = ".\db-pruebitas-key.pem"

git -C .\memento-backend archive --format=tar --output .\memento-backend.tar HEAD
git -C .\Memento-frontend archive --format=tar --output .\memento-frontend.tar HEAD
ssh -i $key $ec2Target "mkdir -p ~/memento/releases/$release/memento-backend ~/memento/releases/$release/Memento-frontend"
scp -i $key .\memento-backend.tar .\memento-frontend.tar "${ec2Target}:memento/releases/$release/"
```

Usa la ruta de la llave que guardaste en la raíz del proyecto:

```powershell
$ec2Target = "ubuntu@ec2-18-225-101-41.us-east-2.compute.amazonaws.com"
$key = ".\db-pruebitas-key.pem"
```

La primera vez, crea el archivo privado de configuración en EC2 desde la plantilla; edítalo ahí y no lo subas al repositorio:

```sh
mkdir -p ~/memento
cp ~/memento/releases/RELEASE/memento-backend/deploy.env.example ~/memento/.env.production
nano ~/memento/.env.production
```

Rellena `APP_DOMAIN`, `APP_URL`, `CORS_ORIGIN`, Supabase, MongoDB Atlas, R2 y las claves disponibles. Para las funciones de video añade la clave Shotstack; para audio configura Stability o una pista propia si Lyria no tiene cuota. No pegues el archivo ni las claves en el chat.

## Extraer y arrancar

Conéctate por SSH, reemplaza `RELEASE` por el valor creado en PowerShell y ejecuta:

```sh
release=RELEASE
cd ~/memento/releases/$release
tar -xf memento-backend.tar -C memento-backend
tar -xf memento-frontend.tar -C Memento-frontend
cp ~/memento/.env.production memento-backend/.env.production
cd memento-backend
sudo docker compose --env-file .env.production config --quiet
sudo docker compose --parallel 1 --env-file .env.production build
sudo docker compose --env-file .env.production up -d
sudo docker compose ps
sudo docker compose logs -f --tail=100 api worker frontend caddy
```

Para despliegues siguientes, repite el empaquetado con otro `release`; conserva `~/memento/.env.production`. El nombre de proyecto Compose permanece `memento`, por lo que reemplaza los contenedores existentes y conserva los volúmenes de certificados de Caddy. El release anterior queda disponible para rollback.

Comandos útiles:

```sh
sudo docker compose ps
sudo docker compose logs -f --tail=100 api worker
sudo docker compose restart api worker
sudo docker compose down       # detiene contenedores; conserva volúmenes
```

## Cosas que no se copian automáticamente

- Ejecuta las migraciones pendientes de Supabase antes del cambio de API.
- El bucket R2 debe aceptar el origen web de producción. Las cargas se suben directamente del navegador a R2, no atraviesan Nginx.
- Las URLs OAuth de Supabase/Google deben usar el dominio real. Para Google Drive, HTTP por IP no basta: usa dominio con HTTPS.
- MongoDB se conecta a Atlas usando `MONGODB_URI`; revisa que Atlas permita la IP de salida de EC2.
