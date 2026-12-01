const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;

const downloadsDir = path.join(__dirname, 'downloads');
if (!fs.existsSync(downloadsDir)) {
    fs.mkdirSync(downloadsDir);
}

const ffmpegExe = path.join(__dirname, 'node_modules', 'ytdlp-nodejs', 'bin', 'ffmpeg.exe');

function encontrarYtDlpBin() {
    const candidatos = [
        path.join(__dirname, 'node_modules', 'ytdlp-nodejs', 'bin', 'yt-dlp.exe'),
        path.join(__dirname, 'node_modules', 'ytdlp-nodejs', 'yt-dlp.exe'),
        'yt-dlp'
    ];
    for (const c of candidatos) {
        if (c === 'yt-dlp' || fs.existsSync(c)) return c;
    }
    return 'yt-dlp';
}

const ytdlpBin = encontrarYtDlpBin();

// Limpa arquivos temporários a cada 2 minutos
setInterval(() => {
    fs.readdir(downloadsDir, (err, files) => {
        if (err) return;
        const agora = Date.now();
        files.forEach((file) => {
            const fullPath = path.join(downloadsDir, file);
            fs.stat(fullPath, (statErr, stats) => {
                if (!statErr && agora - stats.mtimeMs > 3 * 60 * 1000) {
                    fs.unlink(fullPath, () => {});
                }
            });
        });
    });
}, 2 * 60 * 1000);

app.use(express.json());

function limparNomeSom(nome) {
    return (nome || 'som_youtube')
        .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 110) || 'som_youtube';
}

// Extrai o ID de 11 caracteres do YouTube de qualquer link (watch, youtu.be, shorts, playlist com v=)
function extrairVideoId(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    const regexes = [
        /(?:youtube\.com\/watch\?.*v=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{11})/,
        /[?&]v=([A-Za-z0-9_-]{11})/
    ];
    for (const rx of regexes) {
        const match = trimmed.match(rx);
        if (match && match[1]) return match[1];
    }
    return null;
}

function normalizarUrlYouTube(rawUrl) {
    const id = extrairVideoId(rawUrl);
    return id ? `https://www.youtube.com/watch?v=${id}` : rawUrl.trim();
}

function rodarComando(bin, args, timeoutMs = 35000) {
    return new Promise((resolve, reject) => {
        const proc = spawn(bin, args, { windowsHide: true });
        let stdout = '';
        let stderr = '';
        let finalizado = false;

        const timer = setTimeout(() => {
            if (!finalizado) {
                finalizado = true;
                proc.kill();
                reject(new Error('Tempo limite excedido na extração local.'));
            }
        }, timeoutMs);

        proc.stdout.on('data', (d) => { stdout += d.toString(); });
        proc.stderr.on('data', (d) => { stderr += d.toString(); });

        proc.on('error', (err) => {
            if (!finalizado) {
                finalizado = true;
                clearTimeout(timer);
                reject(err);
            }
        });

        proc.on('close', (code) => {
            if (!finalizado) {
                finalizado = true;
                clearTimeout(timer);
                if (code === 0) resolve({ stdout, stderr });
                else reject(new Error(stderr.trim() || `Código ${code}`));
            }
        });
    });
}

// Busca título oficial via oEmbed do YouTube (rápido e leve)
async function obterTituloOEmbed(cleanUrl) {
    try {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
        if (!res.ok) return null;
        const data = await res.json();
        return data && data.title ? limparNomeSom(data.title) : null;
    } catch {
        return null;
    }
}

// Fallback via API Cobalt (quando disponível) para obter URL direta de áudio
async function obterAudioViaFallback(cleanUrl) {
    const endpoints = [
        'https://api.cobalt.tools/api/json',
        'https://cobalt-api.kwiatekmiki.com/api/json'
    ];

    for (const endpoint of endpoints) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 12000);

            const res = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Accept': 'application/json',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    url: cleanUrl,
                    downloadMode: 'audio',
                    audioFormat: 'mp3',
                    audioBitrate: '192'
                }),
                signal: controller.signal
            });

            clearTimeout(timer);
            if (!res.ok) continue;
            const data = await res.json();
            if (data && data.url) {
                return data.url;
            }
        } catch (_) {}
    }
    return null;
}

app.get('/', (req, res) => {
    res.send(`
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>SonicMP3 — YouTube para MP3 Autônomo</title>
        <style>
            :root {
                --primary: #ff2e55;
                --primary-hover: #e02246;
                --accent: #00e676;
                --bg: #09090d;
                --card: #14141d;
                --input: #1d1d29;
                --text: #ffffff;
                --muted: #9595a9;
                --border: rgba(255, 255, 255, 0.08);
            }
            * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, sans-serif; }
            body {
                margin: 0;
                min-height: 100vh;
                display: flex;
                justify-content: center;
                align-items: center;
                padding: 20px;
                color: var(--text);
                background: radial-gradient(circle at 50% 0%, #241326 0%, var(--bg) 65%);
            }
            .box {
                width: 100%;
                max-width: 540px;
                background: var(--card);
                border: 1px solid var(--border);
                border-radius: 22px;
                padding: 34px;
                box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
            }
            .top-row {
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-bottom: 12px;
            }
            .tag {
                background: rgba(255, 46, 85, 0.16);
                color: var(--primary);
                font-size: 11px;
                font-weight: 800;
                letter-spacing: 0.7px;
                padding: 5px 12px;
                border-radius: 999px;
            }
            .quality {
                font-size: 12px;
                color: var(--muted);
                font-weight: 600;
            }
            h1 {
                margin: 0 0 6px 0;
                font-size: 28px;
                font-weight: 800;
            }
            .desc {
                margin: 0 0 24px 0;
                font-size: 14px;
                color: var(--muted);
            }
            .row {
                display: flex;
                gap: 8px;
                margin-bottom: 16px;
            }
            input {
                flex: 1;
                padding: 14px 16px;
                border-radius: 12px;
                border: 1px solid #2c2c3e;
                background: var(--input);
                color: var(--text);
                font-size: 14px;
                outline: none;
                transition: border-color 0.2s;
            }
            input:focus { border-color: var(--primary); }
            .btn-sec {
                padding: 0 16px;
                border-radius: 12px;
                border: 1px solid #323247;
                background: #242433;
                color: var(--text);
                font-weight: 700;
                font-size: 13px;
                cursor: pointer;
                transition: background 0.2s;
            }
            .btn-sec:hover { background: #2f2f42; }
            .preview {
                display: none;
                align-items: center;
                gap: 12px;
                background: var(--input);
                border: 1px solid var(--border);
                border-radius: 14px;
                padding: 10px 12px;
                margin-bottom: 18px;
            }
            .preview.show { display: flex; }
            .preview img {
                width: 92px;
                height: 52px;
                object-fit: cover;
                border-radius: 8px;
                background: #0f0f16;
            }
            .preview-text {
                flex: 1;
                min-width: 0;
            }
            .preview-title {
                font-size: 14px;
                font-weight: 700;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .preview-sub {
                font-size: 12px;
                color: var(--muted);
                margin-top: 2px;
            }
            .btn-main {
                width: 100%;
                padding: 16px;
                border: none;
                border-radius: 13px;
                background: var(--primary);
                color: #fff;
                font-size: 16px;
                font-weight: 800;
                cursor: pointer;
                box-shadow: 0 8px 24px rgba(255, 46, 85, 0.35);
                transition: transform 0.15s, background 0.2s;
            }
            .btn-main:hover { background: var(--primary-hover); transform: translateY(-1px); }
            .btn-main:disabled {
                background: #3d3d4f;
                box-shadow: none;
                transform: none;
                cursor: not-allowed;
            }
            .progress {
                display: none;
                width: 100%;
                height: 4px;
                background: #242433;
                border-radius: 999px;
                overflow: hidden;
                margin-top: 18px;
            }
            .progress.active { display: block; }
            .bar {
                width: 45%;
                height: 100%;
                background: linear-gradient(90deg, var(--primary), #ff6b86);
                border-radius: 999px;
                animation: slide 1s infinite ease-in-out;
            }
            @keyframes slide {
                0% { transform: translateX(-100%); }
                100% { transform: translateX(300%); }
            }
            #status {
                margin-top: 14px;
                min-height: 20px;
                font-size: 13px;
                text-align: center;
                word-break: break-word;
            }
        </style>
    </head>
    <body>
        <div class="box">
            <div class="top-row">
                <span class="tag">DOWNLOAD AUTÔNOMO MP3</span>
                <span class="quality">Áudio • Nome Real</span>
            </div>
            <h1>YouTube ➔ MP3</h1>
            <p class="desc">Cole o link do som e o arquivo MP3 será gerado e enviado direto para sua pasta Downloads.</p>

            <div class="row">
                <input type="text" id="urlInput" placeholder="https://www.youtube.com/watch?v=... ou youtu.be/..." oninput="atualizarPrevia()" />
                <button type="button" class="btn-sec" onclick="colarLink()">Colar</button>
            </div>

            <div class="preview" id="previewBox">
                <img id="previewImg" src="" alt="Capa do som" />
                <div class="preview-text">
                    <div class="preview-title" id="previewTitle">Som detectado</div>
                    <div class="preview-sub" id="previewSub">Pronto para gerar MP3</div>
                </div>
            </div>

            <button type="button" class="btn-main" id="btnBaixar" onclick="gerarEBaixarMP3()">Criar e Baixar MP3</button>

            <div class="progress" id="progressBar"><div class="bar"></div></div>
            <div id="status"></div>
        </div>

        <script>
            let tituloDetectado = '';
            let timerPrevia = null;

            function extrairIdClient(url) {
                const m = url.match(/(?:youtube\\.com\\/watch\\?.*v=|youtu\\.be\\/|youtube\\.com\\/shorts\\/|youtube\\.com\\/embed\\/|[?&]v=)([A-Za-z0-9_-]{11})/);
                return m ? m[1] : null;
            }

            async function colarLink() {
                try {
                    const txt = await navigator.clipboard.readText();
                    document.getElementById('urlInput').value = txt;
                    atualizarPrevia();
                } catch {
                    alert('Use Ctrl + V para colar o link.');
                }
            }

            function atualizarPrevia() {
                clearTimeout(timerPrevia);
                tituloDetectado = '';
                const url = document.getElementById('urlInput').value.trim();
                const preview = document.getElementById('previewBox');
                const videoId = extrairIdClient(url);

                if (!videoId) {
                    preview.classList.remove('show');
                    return;
                }

                document.getElementById('previewImg').src = \`https://img.youtube.com/vi/\${videoId}/hqdefault.jpg\`;
                document.getElementById('previewTitle').innerText = 'Carregando nome do som...';
                document.getElementById('previewSub').innerText = 'ID: ' + videoId;
                preview.classList.add('show');

                timerPrevia = setTimeout(async () => {
                    try {
                        const r = await fetch('/meta', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ url })
                        });
                        if (r.ok) {
                            const d = await r.json();
                            if (d.title) {
                                tituloDetectado = d.title;
                                document.getElementById('previewTitle').innerText = d.title;
                                document.getElementById('previewSub').innerText = 'Arquivo final: ' + d.title + '.mp3';
                            }
                        }
                    } catch (_) {}
                }, 250);
            }

            function dispararDownloadAutonomo(blob, nomeArquivo) {
                const urlBlob = window.URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = urlBlob;
                link.download = nomeArquivo;
                link.style.display = 'none';
                document.body.appendChild(link);
                link.click();
                setTimeout(() => {
                    link.remove();
                    window.URL.revokeObjectURL(urlBlob);
                }, 1000);
            }

            async function gerarEBaixarMP3() {
                const url = document.getElementById('urlInput').value.trim();
                const btn = document.getElementById('btnBaixar');
                const status = document.getElementById('status');
                const bar = document.getElementById('progressBar');

                if (!url) {
                    status.style.color = '#ff5252';
                    status.innerText = 'Cole o link do YouTube primeiro.';
                    return;
                }

                btn.disabled = true;
                btn.innerText = 'Criando MP3...';
                bar.classList.add('active');
                status.style.color = '#ffca28';
                status.innerText = 'Gerando o arquivo MP3 e preparando o download...';

                try {
                    const res = await fetch('/criar-mp3', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ url, title: tituloDetectado })
                    });

                    if (!res.ok) {
                        const err = await res.json().catch(() => ({}));
                        throw new Error(err.error || 'Não foi possível gerar o MP3.');
                    }

                    const disposition = res.headers.get('content-disposition') || '';
                    const match = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
                    let nomeArquivo = match ? decodeURIComponent(match[1]) : ((tituloDetectado || 'som_youtube') + '.mp3');
                    if (!nomeArquivo.toLowerCase().endsWith('.mp3')) {
                        nomeArquivo += '.mp3';
                    }

                    const blob = await res.blob();
                    dispararDownloadAutonomo(blob, nomeArquivo);

                    status.style.color = '#00e676';
                    status.innerText = 'Download iniciado em Downloads: ' + nomeArquivo;
                } catch (e) {
                    status.style.color = '#ff5252';
                    status.innerText = e.message;
                } finally {
                    btn.disabled = false;
                    btn.innerText = 'Criar e Baixar MP3';
                    bar.classList.remove('active');
                }
            }
        </script>
    </body>
    </html>
    `);
});

app.post('/meta', async (req, res) => {
    const cleanUrl = normalizarUrlYouTube(req.body.url || '');
    const id = extrairVideoId(cleanUrl);
    if (!id) return res.status(400).json({ error: 'Link inválido' });

    const titulo = await obterTituloOEmbed(cleanUrl);
    res.json({
        title: titulo || `som_${id}`,
        thumbnail: `https://img.youtube.com/vi/${id}/hqdefault.jpg`
    });
});

app.post('/criar-mp3', async (req, res) => {
    const cleanUrl = normalizarUrlYouTube(req.body.url || '');
    const id = extrairVideoId(cleanUrl);
    if (!id) {
        return res.status(400).json({ error: 'Link do YouTube inválido ou não reconhecido.' });
    }

    const baseId = `mp3_${id}_${Date.now()}`;
    const templateSaida = path.join(downloadsDir, `${baseId}.%(ext)s`);
    const mp3Esperado = path.join(downloadsDir, `${baseId}.mp3`);

    try {
        let tituloFinal = req.body.title ? limparNomeSom(req.body.title) : null;
        if (!tituloFinal) {
            tituloFinal = await obterTituloOEmbed(cleanUrl);
        }
        if (!tituloFinal) {
            tituloFinal = `som_${id}`;
        }
        const nomeArquivoFinal = `${tituloFinal}.mp3`;

        // Tentativa 1: yt-dlp local + ffmpeg
        const args = [
            '--no-playlist',
            '--no-warnings',
            '-x',
            '--audio-format', 'mp3',
            '--audio-quality', '5',
            '-o', templateSaida
        ];
        if (fs.existsSync(ffmpegExe)) {
            args.push('--ffmpeg-location', ffmpegExe);
        }
        args.push(cleanUrl);

        let gerouLocal = false;
        try {
            await rodarComando(ytdlpBin, args, 30000);
            const arquivoGerado = fs.existsSync(mp3Esperado)
                ? mp3Esperado
                : fs.readdirSync(downloadsDir)
                    .map((f) => path.join(downloadsDir, f))
                    .find((p) => p.includes(baseId) && p.endsWith('.mp3'));

            if (arquivoGerado && fs.existsSync(arquivoGerado)) {
                gerouLocal = true;
                res.setHeader('Content-Type', 'audio/mpeg');
                return res.download(arquivoGerado, nomeArquivoFinal, () => {
                    fs.unlink(arquivoGerado, () => {});
                });
            }
        } catch (errLocal) {
            console.warn('Extração local falhou, tentando fallback:', errLocal.message);
        }

        // Tentativa 2: fallback de áudio direto
        if (!gerouLocal) {
            const audioUrl = await obterAudioViaFallback(cleanUrl);
            if (!audioUrl) {
                throw new Error('O YouTube bloqueou a extração direta no momento. Tente outro vídeo ou atualize o yt-dlp.');
            }

            const audioRes = await fetch(audioUrl);
            if (!audioRes.ok || !audioRes.body) {
                throw new Error('Falha ao obter o fluxo de áudio.');
            }

            const arrayBuffer = await audioRes.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);
            fs.writeFileSync(mp3Esperado, buffer);

            res.setHeader('Content-Type', 'audio/mpeg');
            return res.download(mp3Esperado, nomeArquivoFinal, () => {
                fs.unlink(mp3Esperado, () => {});
            });
        }
    } catch (error) {
        fs.readdir(downloadsDir, (err, files) => {
            if (!err) {
                files
                    .filter((f) => f.startsWith(baseId))
                    .forEach((f) => fs.unlink(path.join(downloadsDir, f), () => {}));
            }
        });
        console.error('Erro em /criar-mp3:', error.message);
        res.status(500).json({ error: error.message || 'Erro ao criar MP3.' });
    }
});

app.listen(PORT, () => {
    console.log(`Servidor rodando! Acesse: http://localhost:${PORT}`);
});