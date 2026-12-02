from __future__ import annotations

import calendar
import json
import os
import re
from datetime import datetime, date
from pathlib import Path
from typing import List, Dict, Any, Optional, Tuple

from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

from regras_doutores import (
    montar_mapa_creditos,
    aplicar_desconto,
    listar_saldos_finais,
    persistir_saldos_mensais,
)


# Login do sistema da clínica: vem dos Secrets do GitHub (Settings > Secrets and variables > Actions),
# nunca escrito aqui no código, porque o repositório é público.
def _limpar_secret(valor: str) -> tuple[str, bool]:
    """Tira espaços, quebras de linha e aspas em volta (ex.: quem cadastrou "LOGIN" com as aspas do código antigo)."""
    v = (valor or "").replace("\r", "").replace("\n", "").strip()
    tinha_aspas = False
    while len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'“”‘’":
        v = v[1:-1].strip()
        tinha_aspas = True
    for a in "“”‘’":
        if v.startswith(a) or v.endswith(a):
            v = v.strip(a).strip()
            tinha_aspas = True
    return v, tinha_aspas


USUARIO, _aspas_u = _limpar_secret(os.getenv("CLINICA_USUARIO", ""))
SENHA, _aspas_s = _limpar_secret(os.getenv("CLINICA_SENHA", ""))
print(f"[INFO] Login lido dos Secrets: usuário com {len(USUARIO)} caractere(s)"
      + ("; aspas removidas do usuário" if _aspas_u else "")
      + ("; aspas removidas da senha" if _aspas_s else "") + ".")
if not USUARIO or not SENHA:
    raise SystemExit("[ERRO] Faltam os Secrets CLINICA_USUARIO e CLINICA_SENHA no GitHub (Settings > Secrets and variables > Actions).")
ANO_REFERENCIA = 2026
MODO_COLETA = os.getenv("MODO_COLETA", "rapido").strip().lower()

SISTEMAS = [
    {"unidade": "Caxias", "url": "http://caxias.topesteticabucal.com.br/sistema"},
    {"unidade": "Farroupilha", "url": "http://farroupilha.topesteticabucal.com.br/sistema"},
    {"unidade": "Bento", "url": "http://bento.topesteticabucal.com.br/sistema"},
    {"unidade": "Encantado", "url": "http://encantado.topesteticabucal.com.br/sistema"},
    {"unidade": "Soledade", "url": "http://soledade.topesteticabucal.com.br/sistema"},
    {"unidade": "Garibaldi", "url": "http://garibaldi.topesteticabucal.com.br/sistema"},
    {"unidade": "Veranopolis", "url": "http://veranopolis.topesteticabucal.com.br/sistema"},
    {"unidade": "Ssdocai", "url": "http://ssdocai.topesteticabucal.com.br/sistema"},
    {"unidade": "FloresDaCunha", "url": "http://flores.topesteticabucal.com.br/sistema"},
]

PASTA_DATA = Path("data")
ARQUIVO_PIX = PASTA_DATA / "pix_doutores.json"
ARQUIVO_SALDOS = PASTA_DATA / "saldos_doutores.json"
ARQUIVO_RESUMO = PASTA_DATA / "resumo_pix_doutores.json"
ARQUIVO_ERROS = PASTA_DATA / "erros_pix_doutores.json"


def carregar_json(caminho: Path, padrao: Any) -> Any:
    if not caminho.exists():
        return padrao
    with open(caminho, "r", encoding="utf-8") as f:
        return json.load(f)


def salvar_json(dados: Any, caminho: Path) -> None:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    with open(caminho, "w", encoding="utf-8") as f:
        json.dump(dados, f, ensure_ascii=False, indent=2)


def parse_valor(texto: str) -> float:
    texto = (texto or "").strip()
    if not texto:
        return 0.0

    texto = texto.replace("R$", "").replace(".", "").replace(",", ".")
    texto = re.sub(r"[^\d.\-]", "", texto)

    try:
        return round(float(texto), 2)
    except ValueError:
        return 0.0


def competencia_anterior(competencia: str) -> Optional[str]:
    ano, mes = map(int, competencia.split("-"))
    if mes == 1:
        return f"{ano - 1}-12"
    return f"{ano}-{mes - 1:02d}"


def obter_mes_atual_referencia() -> str:
    hoje = date.today()
    if hoje.year == ANO_REFERENCIA:
        return f"{ANO_REFERENCIA}-{hoje.month:02d}"
    return f"{ANO_REFERENCIA}-12"


def gerar_competencias() -> List[str]:
    competencia_env = os.getenv("COMPETENCIA", "").strip()

    if competencia_env:
        if not re.fullmatch(r"\d{4}-\d{2}", competencia_env):
            raise ValueError(f"COMPETENCIA inválida: {competencia_env}. Use YYYY-MM, ex: 2026-04")

        ano, mes = map(int, competencia_env.split("-"))
        if mes < 1 or mes > 12:
            raise ValueError(f"Mês inválido em COMPETENCIA: {competencia_env}")

        return [competencia_env]

    mes_atual = int(obter_mes_atual_referencia().split("-")[1])

    if MODO_COLETA == "historico":
        return [f"{ANO_REFERENCIA}-{mes:02d}" for mes in range(1, mes_atual + 1)]

    return [obter_mes_atual_referencia()]


def obter_datas_competencia(competencia: str) -> Tuple[str, str]:
    ano, mes = map(int, competencia.split("-"))
    ultimo_dia = calendar.monthrange(ano, mes)[1]
    return f"01/{mes:02d}/{ano}", f"{ultimo_dia:02d}/{mes:02d}/{ano}"


def preencher_primeiro_seletor_existente(page, seletores: List[str], valor: str) -> bool:
    for seletor in seletores:
        try:
            locator = page.locator(seletor)
            if locator.count() > 0 and locator.first.is_visible():
                locator.first.fill(valor)
                return True
        except Exception:
            continue
    return False


def clicar_primeiro_existente(page, seletores: List[str]) -> bool:
    for seletor in seletores:
        try:
            locator = page.locator(seletor)
            if locator.count() > 0 and locator.first.is_visible():
                locator.first.click()
                return True
        except Exception:
            continue
    return False


def setar_valor_input(locator, valor: str) -> None:
    locator.scroll_into_view_if_needed()
    locator.click(timeout=5000)

    try:
        locator.press("Control+A")
        locator.press("Backspace")
    except Exception:
        pass

    try:
        locator.fill(valor)
    except Exception:
        pass

    locator.evaluate(
        """(el, value) => {
            el.removeAttribute('readonly');
            el.value = value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
        }""",
        valor,
    )


def fazer_login(page, url: str) -> None:
    page.goto(url, wait_until="domcontentloaded", timeout=45000)

    ok_user = preencher_primeiro_seletor_existente(page, [
        'input[name="login"]', 'input[name="usuario"]', '#login', '#usuario', 'input[type="text"]'
    ], USUARIO)

    if not ok_user:
        raise RuntimeError("Campo de usuário não encontrado.")

    ok_pass = preencher_primeiro_seletor_existente(page, [
        'input[name="senha"]', '#senha', 'input[type="password"]'
    ], SENHA)

    if not ok_pass:
        raise RuntimeError("Campo de senha não encontrado.")

    clicou = clicar_primeiro_existente(page, [
        'button[type="submit"]',
        'input[type="submit"]',
        'button:has-text("Entrar")',
        'button:has-text("Login")',
        'a:has-text("Entrar")',
    ])

    if not clicou:
        raise RuntimeError("Botão de login não encontrado.")

    page.wait_for_load_state("networkidle", timeout=45000)
    page.wait_for_timeout(800)

    # Se o campo de senha continua na tela, o sistema recusou o login.
    try:
        senha_visivel = page.locator('input[type="password"]').first.is_visible()
    except Exception:
        senha_visivel = False
    if senha_visivel:
        raise RuntimeError("Login recusado: o sistema não aceitou o usuário/senha dos Secrets.")


def abrir_demonstrativo(page) -> None:
    clicou_financas = clicar_primeiro_existente(page, [
        'text="FINANÇAS"', 'text="Finanças"', 'a:has-text("FINANÇAS")', 'a:has-text("Finanças")'
    ])
    if not clicou_financas:
        raise RuntimeError("Menu Finanças não encontrado (o login entrou, mas o usuário pode estar sem permissão no Financeiro).")

    page.wait_for_timeout(600)

    clicou_demonstrativo = clicar_primeiro_existente(page, [
        'text="Demonstrativo de Resultado"',
        'text="Demonstrativo de Resultados"',
        'a:has-text("Demonstrativo de Resultado")',
        'a:has-text("Demonstrativo de Resultados")',
    ])
    if not clicou_demonstrativo:
        raise RuntimeError("Tela Demonstrativo de Resultado não encontrada.")

    page.wait_for_load_state("networkidle", timeout=45000)
    page.wait_for_timeout(1200)


def localizar_campos_periodo(page):
    inputs = page.locator("input")
    candidatos = []

    for i in range(inputs.count()):
        try:
            loc = inputs.nth(i)
            if not loc.is_visible():
                continue

            tipo = (loc.get_attribute("type") or "text").lower()
            if tipo in ["hidden", "submit", "button", "checkbox", "radio", "file"]:
                continue

            value = (loc.input_value() or "").strip()
            placeholder = (loc.get_attribute("placeholder") or "").lower()
            name = (loc.get_attribute("name") or "").lower()
            id_attr = (loc.get_attribute("id") or "").lower()

            if (
                re.match(r"\d{2}/\d{2}/\d{4}", value)
                or "data" in placeholder
                or "data" in name
                or "data" in id_attr
                or "periodo" in placeholder
                or "periodo" in name
                or "periodo" in id_attr
            ):
                candidatos.append(loc)
        except Exception:
            continue

    if len(candidatos) >= 2:
        return candidatos[0], candidatos[1]

    raise RuntimeError("Campos de data do período não encontrados.")


def buscar_competencia(page, competencia: str) -> None:
    data_inicio, data_fim = obter_datas_competencia(competencia)

    campo_inicio, campo_fim = localizar_campos_periodo(page)
    setar_valor_input(campo_inicio, data_inicio)
    setar_valor_input(campo_fim, data_fim)

    page.wait_for_timeout(300)

    clicou_buscar = clicar_primeiro_existente(page, [
        'button:has-text("Buscar")',
        'input[value="Buscar"]',
        'text="Buscar"',
    ])

    if not clicou_buscar:
        raise RuntimeError("Botão Buscar não encontrado.")

    page.wait_for_load_state("networkidle", timeout=45000)
    page.wait_for_timeout(1200)


def linha_eh_pix_doutores(metodo_raw: str) -> bool:
    return "pix doutores" in (metodo_raw or "").lower()


def limpar_nome_responsavel(texto: str) -> str:
    nome = (texto or "").strip()
    if not nome:
        return ""

    nome = re.sub(r"\s+", " ", nome)
    nome = re.sub(r"\b\d+\b", "", nome)
    nome = re.sub(r"^(dr\.?|dra\.?|doutor|doutora)\s+", "", nome, flags=re.IGNORECASE)
    nome = re.sub(r"\s+", " ", nome).strip(" -:")
    return nome.strip()


def extrair_responsavel_fiscal_do_metodo(metodo_raw: str) -> str:
    linhas = [l.strip() for l in (metodo_raw or "").split("\n") if l.strip()]
    if not linhas:
        return ""

    ignorar_prefixos = ["pix doutores", "maquina", "máquina"]

    candidatos = []
    for linha in linhas:
        ll = linha.lower()
        if any(ll.startswith(prefixo) for prefixo in ignorar_prefixos):
            continue
        if re.fullmatch(r"[\d\s\-./]+", linha):
            continue
        candidatos.append(linha)

    if candidatos:
        return limpar_nome_responsavel(candidatos[0])

    if len(linhas) > 1:
        return limpar_nome_responsavel(linhas[1])

    return ""


def extrair_info_origem(origem_raw: str) -> Dict[str, Any]:
    texto = (origem_raw or "").strip()

    paciente = texto
    parcela = ""
    codigo = ""

    match_codigo = re.search(r"\((\d+)\)", texto)
    if match_codigo:
        codigo = match_codigo.group(1)

    match_parcela = re.search(r"\(Parcela\s+([^)]+)\)", texto, flags=re.IGNORECASE)
    if match_parcela:
        parcela = match_parcela.group(1)

    paciente = re.sub(r"\(\d+\)", "", paciente).strip()
    paciente = re.sub(r"\(Parcela\s+[^)]+\)", "", paciente, flags=re.IGNORECASE).strip()
    paciente = re.sub(r"\s+", " ", paciente).strip()

    return {
        "origem_completa": texto,
        "paciente": paciente,
        "codigo_origem": codigo,
        "parcela": parcela,
    }


def interpretar_linha(
    linha,
    unidade: str,
    mapa_creditos: Dict[str, Dict[str, Any]],
    competencia: str
) -> Optional[Dict[str, Any]]:
    colunas = linha.locator("td")
    qtd_colunas = colunas.count()

    if qtd_colunas < 5:
        return None

    try:
        data = colunas.nth(0).inner_text().strip()
        metodo_raw = colunas.nth(1).inner_text().strip()
        origem_raw = colunas.nth(2).inner_text().strip()
        valor_texto = colunas.nth(3).inner_text().strip()
        valor_desc_texto = colunas.nth(4).inner_text().strip()
        linha_original = linha.inner_text().strip()
    except Exception:
        return None

    if not linha_eh_pix_doutores(metodo_raw):
        return None

    responsavel_fiscal = limpar_nome_responsavel(extrair_responsavel_fiscal_do_metodo(metodo_raw))
    valor = parse_valor(valor_texto)
    valor_com_descontos = parse_valor(valor_desc_texto)
    info_origem = extrair_info_origem(origem_raw)

    if responsavel_fiscal:
        desconto = aplicar_desconto(mapa_creditos, responsavel_fiscal, valor)
    else:
        desconto = {
            "doutor_encontrado": False,
            "doutor_id": None,
            "nome_padronizado": "Sem responsável fiscal",
            "credito_antes": 0.0,
            "valor_descontado": 0.0,
            "credito_depois": 0.0,
            "utilizado_depois": 0.0,
            "pendente": valor,
        }

    return {
        "unidade": unidade,
        "data": data,
        "competencia": competencia,
        "metodo_pagamento": "Pix Doutores",
        "responsavel_fiscal_lido": responsavel_fiscal,
        "doutor_id": desconto["doutor_id"],
        "doutor_final": desconto["nome_padronizado"] or "Sem responsável fiscal",
        "doutor_encontrado": desconto["doutor_encontrado"],
        "paciente": info_origem["paciente"],
        "codigo_origem": info_origem["codigo_origem"],
        "parcela": info_origem["parcela"],
        "origem": info_origem["origem_completa"],
        "valor": valor,
        "valor_com_descontos": valor_com_descontos,
        "credito_antes": desconto["credito_antes"],
        "valor_descontado": desconto["valor_descontado"],
        "credito_depois": desconto["credito_depois"],
        "utilizado_depois": desconto["utilizado_depois"],
        "pendente": desconto["pendente"],
        "linha_original": linha_original,
        "coletado_em": datetime.now().isoformat(),
    }


def extrair_linhas_pix(page, unidade: str, mapa_creditos: Dict[str, Dict[str, Any]], competencia: str) -> List[Dict[str, Any]]:
    resultados: List[Dict[str, Any]] = []
    tabelas = page.locator("table")

    total_tabelas = tabelas.count()
    if total_tabelas == 0:
        raise RuntimeError("Nenhuma tabela encontrada na tela.")

    for i in range(total_tabelas):
        tabela = tabelas.nth(i)
        linhas = tabela.locator("tr")

        for j in range(linhas.count()):
            linha = linhas.nth(j)
            registro = interpretar_linha(linha, unidade, mapa_creditos, competencia)
            if registro:
                resultados.append(registro)

    return resultados


def processar_unidade(
    browser,
    sistema: Dict[str, str],
    competencias: List[str],
    resultados_por_competencia: Dict[str, List[Dict[str, Any]]],
    erros_por_competencia: Dict[str, List[Dict[str, Any]]],
    mapas_creditos: Dict[str, Dict[str, Dict[str, Any]]]
) -> None:
    unidade = sistema["unidade"]
    url = sistema["url"]
    print(f"[INFO] Processando unidade: {unidade}")

    context = browser.new_context()
    page = context.new_page()
    page.set_default_timeout(25000)

    try:
        fazer_login(page, url)

        for competencia in competencias:
            try:
                abrir_demonstrativo(page)
                buscar_competencia(page, competencia)

                resultados = extrair_linhas_pix(page, unidade, mapas_creditos[competencia], competencia)
                resultados_por_competencia[competencia].extend(resultados)

                print(f"[INFO] {unidade}: {len(resultados)} linha(s) PIX DOUTORES encontrada(s).")
            except Exception as e:
                print(f"[ERRO] {unidade} {competencia}: {e}")
                erros_por_competencia[competencia].append({
                    "unidade": unidade,
                    "competencia": competencia,
                    "erro": str(e),
                    "coletado_em": datetime.now().isoformat(),
                })

    except PlaywrightTimeoutError:
        print(f"[ERRO] Timeout na unidade {unidade}")
        for competencia in competencias:
            erros_por_competencia[competencia].append({
                "unidade": unidade,
                "competencia": competencia,
                "erro": "Timeout ao acessar sistema",
                "coletado_em": datetime.now().isoformat(),
            })
    except Exception as e:
        print(f"[ERRO] Falha na unidade {unidade}: {e}")
        for competencia in competencias:
            erros_por_competencia[competencia].append({
                "unidade": unidade,
                "competencia": competencia,
                "erro": str(e),
                "coletado_em": datetime.now().isoformat(),
            })
    finally:
        context.close()


def gerar_resumo(dados: List[Dict[str, Any]], competencia: str) -> Dict[str, Any]:
    total_valor = round(sum(float(d.get("valor", 0.0)) for d in dados), 2)
    total_descontado = round(sum(float(d.get("valor_descontado", 0.0)) for d in dados), 2)
    total_pendente = round(sum(float(d.get("pendente", 0.0)) for d in dados), 2)

    por_unidade: Dict[str, Dict[str, Any]] = {}
    por_doutor: Dict[str, Dict[str, Any]] = {}

    for item in dados:
        unidade = item["unidade"]
        doutor = item["doutor_final"]

        por_unidade.setdefault(unidade, {"unidade": unidade, "quantidade": 0, "valor": 0.0})
        por_unidade[unidade]["quantidade"] += 1
        por_unidade[unidade]["valor"] = round(por_unidade[unidade]["valor"] + float(item["valor"]), 2)

        por_doutor.setdefault(doutor, {"doutor": doutor, "quantidade": 0, "valor_descontado": 0.0})
        por_doutor[doutor]["quantidade"] += 1
        por_doutor[doutor]["valor_descontado"] = round(
            por_doutor[doutor]["valor_descontado"] + float(item["valor_descontado"]), 2
        )

    return {
        "competencia": competencia,
        "gerado_em": datetime.now().isoformat(),
        "quantidade_total": len(dados),
        "valor_total": total_valor,
        "valor_total_descontado": total_descontado,
        "valor_total_pendente": total_pendente,
        "por_unidade": sorted(por_unidade.values(), key=lambda x: x["unidade"].lower()),
        "por_doutor": sorted(por_doutor.values(), key=lambda x: x["doutor"].lower()),
    }


def normalizar_lista(valor: Any) -> List[Any]:
    return valor if isinstance(valor, list) else []


def normalizar_dict(valor: Any) -> Dict[str, Any]:
    return valor if isinstance(valor, dict) else {}


def remover_competencias_da_lista(lista: List[Dict[str, Any]], competencias: set[str]) -> List[Dict[str, Any]]:
    return [item for item in lista if str(item.get("competencia", "")) not in competencias]


def main() -> None:
    competencias = gerar_competencias()
    competencias_set = set(competencias)

    print(f"[INFO] Modo de coleta: {MODO_COLETA}")
    print(f"[INFO] Competências alvo: {competencias}")

    mapas_creditos: Dict[str, Dict[str, Dict[str, Any]]] = {}
    for competencia in competencias:
        mapas_creditos[competencia] = montar_mapa_creditos(
            competencia=competencia,
            competencia_anterior=competencia_anterior(competencia),
        )

    resultados_por_competencia = {competencia: [] for competencia in competencias}
    erros_por_competencia = {competencia: [] for competencia in competencias}

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)

        for sistema in SISTEMAS:
            processar_unidade(
                browser=browser,
                sistema=sistema,
                competencias=competencias,
                resultados_por_competencia=resultados_por_competencia,
                erros_por_competencia=erros_por_competencia,
                mapas_creditos=mapas_creditos,
            )

        browser.close()

    # Proteção: se NENHUMA unidade funcionou (ex.: senha errada nos Secrets), não grava nada,
    # para não apagar os PIX já coletados no mês. O robô termina com erro e os dados ficam como estavam.
    unidades_com_erro = {e["unidade"] for c in competencias for e in erros_por_competencia[c]}
    unidades_ok = [s["unidade"] for s in SISTEMAS if s["unidade"] not in unidades_com_erro]
    if not unidades_ok:
        print("[ERRO] Nenhuma unidade foi coletada (todas falharam). Confira o login nos Secrets CLINICA_USUARIO e CLINICA_SENHA.")
        print("[ERRO] Nada foi gravado: os dados anteriores foram mantidos.")
        raise SystemExit(1)
    print(f"[INFO] Unidades coletadas: {len(unidades_ok)} de {len(SISTEMAS)}.")

    registros_existentes = normalizar_lista(carregar_json(ARQUIVO_PIX, []))
    erros_existentes = normalizar_lista(carregar_json(ARQUIVO_ERROS, []))
    saldos_existentes = normalizar_dict(carregar_json(ARQUIVO_SALDOS, {}))
    resumos_existentes = normalizar_dict(carregar_json(ARQUIVO_RESUMO, {}))

    if MODO_COLETA == "historico":
        registros_existentes = []
        erros_existentes = []
        saldos_existentes = {}
        resumos_existentes = {}
    else:
        registros_existentes = remover_competencias_da_lista(registros_existentes, competencias_set)
        erros_existentes = remover_competencias_da_lista(erros_existentes, competencias_set)

    for competencia in competencias:
        resultados = resultados_por_competencia[competencia]
        erros = erros_por_competencia[competencia]
        resumo = gerar_resumo(resultados, competencia)
        saldos_finais = listar_saldos_finais(mapas_creditos[competencia])

        persistir_saldos_mensais(competencia, mapas_creditos[competencia])

        registros_existentes.extend(resultados)
        erros_existentes.extend(erros)
        saldos_existentes[competencia] = saldos_finais
        resumos_existentes[competencia] = resumo

        salvar_json(resultados, PASTA_DATA / f"pix_doutores_{competencia}.json")
        salvar_json(saldos_finais, PASTA_DATA / f"saldos_doutores_{competencia}.json")
        salvar_json(resumo, PASTA_DATA / f"resumo_pix_doutores_{competencia}.json")
        salvar_json(erros, PASTA_DATA / f"erros_pix_doutores_{competencia}.json")

    salvar_json(registros_existentes, ARQUIVO_PIX)
    salvar_json(erros_existentes, ARQUIVO_ERROS)
    salvar_json(saldos_existentes, ARQUIVO_SALDOS)
    salvar_json(resumos_existentes, ARQUIVO_RESUMO)

    print(f"[OK] Arquivo gerado: {ARQUIVO_PIX}")
    print(f"[OK] Arquivo gerado: {ARQUIVO_SALDOS}")
    print(f"[OK] Arquivo gerado: {ARQUIVO_RESUMO}")
    print(f"[OK] Arquivo gerado: {ARQUIVO_ERROS}")


if __name__ == "__main__":
    main()
