"""Cofre dos dados do PIX Doutores.

Os dados (pasta data/) NÃO ficam no repositório em texto aberto. Eles ficam no ramo "cofre",
cifrados com AES-256-GCM. A chave vem do Secret PIX_FRASE (a mesma frase cadastrada no porteiro da Cloudflare).

  python cofre.py abrir     -> baixa o ramo cofre e descifra para a pasta data/
  python cofre.py fechar    -> se a pasta data/ mudou, cifra e grava um novo ramo cofre (sem histórico)
  python cofre.py conferir  -> confere se o cofre abre e tem todos os arquivos da pasta data/ atual (antes da limpeza)

Os registros (logs) mostram só quantidades, nunca dados.
"""
from __future__ import annotations

import gzip
import hashlib
import io
import os
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

DATA = Path("data")
RAMO = "cofre"
ASSINATURA_ANTERIOR = Path(".git") / "cofre_assinatura"


def chave() -> bytes:
    frase = os.getenv("PIX_FRASE", "").strip()
    if len(frase) < 20:
        sys.exit("[ERRO] O Secret PIX_FRASE não está cadastrado (ou tem menos de 20 caracteres).")
    return hashlib.sha256(("pix-doutores|" + frase).encode("utf-8")).digest()


def cifrar(dados: bytes) -> bytes:
    nonce = os.urandom(12)
    return nonce + AESGCM(chave()).encrypt(nonce, dados, None)


def decifrar(dados: bytes) -> bytes:
    try:
        return AESGCM(chave()).decrypt(dados[:12], dados[12:], None)
    except Exception:
        sys.exit("[ERRO] Não consegui abrir o cofre: a frase PIX_FRASE está diferente da usada para fechar.")


def git(*args: str, check: bool = True, binario: bool = False):
    r = subprocess.run(["git", *args], capture_output=True, text=not binario)
    if check and r.returncode != 0:
        sys.exit(f"[ERRO] git {args[0]} falhou.")
    return r


def arquivos() -> list[Path]:
    return sorted(p for p in DATA.rglob("*") if p.is_file()) if DATA.exists() else []


def assinatura() -> str:
    h = hashlib.sha256()
    for p in arquivos():
        h.update(str(p.relative_to(DATA)).encode() + b"\0" + p.read_bytes() + b"\0")
    return h.hexdigest()


def empacotar() -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=9) as tar:
        for p in arquivos():
            info = tarfile.TarInfo(str(p.relative_to(DATA)))
            conteudo = p.read_bytes()
            info.size = len(conteudo)
            info.mtime = 0
            tar.addfile(info, io.BytesIO(conteudo))
    return buf.getvalue()


def baixar_cofre() -> dict[str, bytes] | None:
    if git("fetch", "-q", "--depth=1", "origin", RAMO, check=False).returncode != 0:
        return None
    saida = {}
    for nome in ("estado.tar.gz.enc", "estado.sha256"):
        r = git("show", f"FETCH_HEAD:{nome}", check=False, binario=True)
        if r.returncode == 0:
            saida[nome] = r.stdout
    return saida if "estado.tar.gz.enc" in saida else None


def extrair(estado_cifrado: bytes, destino: Path) -> int:
    aberto = decifrar(estado_cifrado)  # decifra antes de mexer na pasta
    if destino.exists():
        shutil.rmtree(destino)
    destino.mkdir(parents=True)
    with tarfile.open(fileobj=io.BytesIO(aberto), mode="r:gz") as tar:
        membros = tar.getmembers()
        tar.extractall(destino, filter="data")
    return len(membros)


def abrir() -> None:
    cofre = baixar_cofre()
    if cofre is None:
        if arquivos():
            print(f"[INFO] Cofre ainda não existe. Primeira vez: usando a pasta data atual ({len(arquivos())} arquivos).")
            ASSINATURA_ANTERIOR.write_text("")
            return
        sys.exit("[ERRO] Cofre não encontrado e a pasta data está vazia.")
    n = extrair(cofre["estado.tar.gz.enc"], DATA)
    ASSINATURA_ANTERIOR.write_text(cofre.get("estado.sha256", b"").decode().strip())
    print(f"[OK] Cofre aberto: {n} arquivos.")


def fechar() -> None:
    if not arquivos():
        sys.exit("[ERRO] Pasta data vazia: nada para guardar (o cofre não foi alterado).")
    if not (DATA / "dashboard_data.json").exists():
        sys.exit("[ERRO] Falta data/dashboard_data.json (o cofre não foi alterado).")
    nova = assinatura()
    anterior = ASSINATURA_ANTERIOR.read_text().strip() if ASSINATURA_ANTERIOR.exists() else ""
    if nova == anterior:
        print("[OK] Sem alterações nos dados. Cofre mantido.")
        return

    dash_gz = gzip.compress((DATA / "dashboard_data.json").read_bytes(), compresslevel=9, mtime=0)
    conteudos = {
        "estado.tar.gz.enc": cifrar(empacotar()),
        "dashboard.json.gz.enc": cifrar(dash_gz),
        "estado.sha256": (nova + "\n").encode(),
        "LEIA-ME.txt": "Dados do PIX Doutores cifrados (AES-256-GCM). Só abrem com a chave do porteiro.\n".encode(),
    }
    linhas = []
    for nome, dados in conteudos.items():
        tmp = Path(".git") / ("cofre_" + nome)
        tmp.write_bytes(dados)
        sha = git("hash-object", "-w", str(tmp)).stdout.strip()
        tmp.unlink()
        linhas.append(f"100644 blob {sha}\t{nome}")
    arvore = subprocess.run(["git", "mktree"], input="\n".join(linhas) + "\n", capture_output=True, text=True, check=True).stdout.strip()
    commit = git("commit-tree", arvore, "-m", "Atualiza dados (cifrados)").stdout.strip()
    for tentativa in range(3):
        if git("push", "-q", "--force", "origin", f"{commit}:refs/heads/{RAMO}", check=False).returncode == 0:
            ASSINATURA_ANTERIOR.write_text(nova)
            print(f"[OK] Cofre atualizado ({len(arquivos())} arquivos).")
            return
    sys.exit("[ERRO] Não consegui gravar o cofre no GitHub.")


def conferir() -> None:
    cofre = baixar_cofre()
    if cofre is None:
        sys.exit("[ERRO] O cofre ainda não existe. Rode o robô pelo menos uma vez antes da limpeza.")
    tmp = Path(".git") / "cofre_conferencia"
    n = extrair(cofre["estado.tar.gz.enc"], tmp)
    no_cofre = {str(p.relative_to(tmp)) for p in tmp.rglob("*") if p.is_file()}
    atuais = {str(p.relative_to(DATA)) for p in arquivos()}
    faltando = sorted(atuais - no_cofre)
    import json
    json.loads((tmp / "dashboard_data.json").read_text(encoding="utf-8"))
    shutil.rmtree(tmp)
    if faltando:
        sys.exit(f"[ERRO] O cofre não tem {len(faltando)} arquivo(s) que estão na pasta data. Limpeza cancelada.")
    print(f"[OK] Cofre conferido: {n} arquivos, todos os {len(atuais)} arquivos da pasta data estão guardados.")


if __name__ == "__main__":
    acao = sys.argv[1] if len(sys.argv) > 1 else ""
    {"abrir": abrir, "fechar": fechar, "conferir": conferir}.get(acao, lambda: sys.exit("Use: abrir | fechar | conferir"))()
