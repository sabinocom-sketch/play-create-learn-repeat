# Documentos PDF protegidos

Os PDF finais são colocados em `products/documents/files/` e nunca em `public/`.

Nomes esperados:

- `sudoku-200-desafios-pt.pdf`
- `teoria-musical-licao-1-pt.pdf`
- `teoria-musical-licao-2-pt.pdf`

O build copia estes ficheiros para `protected/documents/` dentro do servidor standalone. A aplicação só os entrega através da rota autenticada `/api/protected/documents/[sku]`, após validar uma licença ativa para o SKU exato.

Não colocar versões provisórias nesta pasta. As capas serão derivadas ou adicionadas apenas depois de os originais finais serem entregues e validados.
