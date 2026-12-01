INSERT INTO products (id, sku, name, category, unit_of_measure, reorder_level) VALUES
  (1,  'SKU-1001', 'Pallet Wrap Film 500mm',         'Packaging',   'ROLL', 50),
  (2,  'SKU-1002', 'Corrugated Box Medium',          'Packaging',   'EA',   200),
  (3,  'SKU-1003', 'Handheld Barcode Scanner',       'Electronics', 'EA',   5),
  (4,  'SKU-1004', 'Thermal Label Roll 4x6',         'Packaging',   'ROLL', 100),
  (5,  'SKU-1005', 'Nitrile Safety Gloves (L)',      'Safety',      'PAIR', 80),
  (6,  'SKU-1006', 'Hi-Vis Safety Vest',             'Safety',      'EA',   30),
  (7,  'SKU-1007', 'Lithium Battery Pack 24V',       'Electronics', 'EA',   10),
  (8,  'SKU-1008', 'Pallet Jack Wheel Assembly',     'Spare Parts', 'EA',   8),
  (9,  'SKU-1009', 'Forklift Hydraulic Filter',      'Spare Parts', 'EA',   6),
  (10, 'SKU-1010', 'Stretch Hood Bag',               'Packaging',   'EA',   40);

INSERT INTO locations (id, warehouse_zone, aisle, shelf) VALUES
  (1, 'A', '01', 'S1'),
  (2, 'A', '01', 'S2'),
  (3, 'A', '02', 'S1'),
  (4, 'B', '01', 'S1'),
  (5, 'B', '01', 'S2'),
  (6, 'B', '02', 'S1'),
  (7, 'C', '01', 'S1'),
  (8, 'C', '02', 'S1'),
  (9, 'C', '03', 'S1');   -- intentionally empty bin

INSERT INTO inventory (id, product_id, location_id, quantity, last_updated) VALUES
  (1,  1,  1, 35,  '2025-01-14 08:30:00'),
  (2,  1,  4, 10,  '2025-01-14 09:10:00'),
  (3,  2,  2, 120, '2025-01-13 16:45:00'),
  (4,  2,  5, 20,  '2025-01-14 07:55:00'),
  (5,  3,  7, 12,  '2025-01-10 11:20:00'),
  (6,  4,  3, 150, '2025-01-12 14:00:00'),
  (7,  4,  6, 60,  '2025-01-12 14:05:00'),
  (8,  5,  4, 150, '2025-01-11 10:30:00'),
  (9,  6,  6, 18,  '2025-01-14 06:40:00'),
  (10, 7,  7, 4,   '2025-01-09 15:15:00'),
  (11, 7,  8, 3,   '2025-01-09 15:20:00'),
  (12, 8,  8, 9,   '2025-01-08 13:00:00'),
  (13, 10, 3, 55,  '2025-01-13 12:10:00');
-- SKU-1009 has no inventory rows (stock-out) to exercise LEFT JOIN / empty-result paths.