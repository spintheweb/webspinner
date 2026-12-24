rm server.sh
wget https://github.com/spintheweb/webspinner/releases/download/v1.0.0/server.sh
chmod +x server.sh 
./server.sh
cd /opt/webspinner
npm audit fix
cd ~
