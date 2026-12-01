SELECT p.sku, p.name, p.reorder_level,
       SUM(CASE WHEN l.warehouse_zone = 'B' THEN i.quantity ELSE 0 END) AS zone_b_qty,
       SUM(i.quantity)                                                  AS total_on_hand,
       p.reorder_level - SUM(i.quantity)                                AS shortfall
FROM products p
JOIN inventory i ON i.product_id = p.id
JOIN locations l ON l.id = i.location_id
GROUP BY p.id
HAVING zone_b_qty > 0 AND total_on_hand < p.reorder_level
ORDER BY shortfall DESC
LIMIT 100
-- => SKU-1002 (60), SKU-1006 (12), SKU-1001 (5)