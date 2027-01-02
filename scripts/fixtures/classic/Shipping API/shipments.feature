Feature: Shipments
  Background:
    * def login = call read('shared/login.feature')
    * def address = read('address.json')

  Scenario Outline: Create <id>
    * def shipment = { id: '<id>', city: '#(address.city)', tenant: '#(login.tenant)' }
    * match shipment == { id: '<id>', city: 'Frankfurt', tenant: 'demo' }
    Examples:
      | id |
      | A1 |
      | A2 |

  Scenario: Read address
    * def file = 'address.json'
    * match read(file).city == 'Frankfurt'
